import { createHash, randomBytes } from 'node:crypto';

export const OTEL_RELAY_PATH = '/otel/v1/traces';
export const OTEL_RELAY_HEADER = 'x-jarvis-token';

const EXPORT_TIMEOUT_MS = 10_000;

export type AttributeValue = string | number | boolean | string[];
export type Attributes = Record<string, AttributeValue | undefined>;

export interface SpanEvent {
  name: string;
  at: number;
  attributes?: Attributes;
}

export interface Span {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  start: number;
  end: number;
  attributes?: Attributes;
  events?: SpanEvent[];
}

export interface TraceConfig {
  url: string;
  headers: Record<string, string>;
  resource: Attributes;
}

export function traceConfig(env: NodeJS.ProcessEnv = process.env, version?: string): TraceConfig | null {
  if (env.OTEL_SDK_DISABLED?.trim().toLowerCase() === 'true') return null;
  const exporters = (env.OTEL_TRACES_EXPORTER ?? 'otlp').split(',').map((name) => name.trim().toLowerCase());
  if (!exporters.includes('otlp')) return null;
  const protocol = (env.OTEL_EXPORTER_OTLP_TRACES_PROTOCOL || env.OTEL_EXPORTER_OTLP_PROTOCOL || 'http/json').trim();
  if (protocol === 'grpc') return null;
  const url = tracesUrl(env);
  if (!url) return null;
  const resource: Attributes = { ...pairs(env.OTEL_RESOURCE_ATTRIBUTES) };
  resource['service.name'] = env.OTEL_SERVICE_NAME?.trim() || 'jarvish';
  if (version) resource['service.version'] = version;
  return {
    url,
    headers: { ...pairs(env.OTEL_EXPORTER_OTLP_HEADERS), ...pairs(env.OTEL_EXPORTER_OTLP_TRACES_HEADERS) },
    resource,
  };
}

function tracesUrl(env: NodeJS.ProcessEnv): string | null {
  const own = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?.trim();
  const base = env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
  const url = own || (base ? `${base.replace(/\/+$/, '')}/v1/traces` : '');
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

function pairs(list: string | undefined): Record<string, string> {
  const found: Record<string, string> = {};
  for (const part of (list ?? '').split(',')) {
    const at = part.indexOf('=');
    if (at <= 0) continue;
    const key = decoded(part.slice(0, at).trim());
    if (key) found[key] = decoded(part.slice(at + 1).trim());
  }
  return found;
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

export function traceIdOf(turnId: string): string {
  return hex(`trace:${turnId}`, 32);
}

export function spanIdOf(turnId: string, name: string): string {
  return hex(`span:${turnId}:${name}`, 16);
}

export function newSpanId(): string {
  return randomBytes(8).toString('hex');
}

function hex(text: string, length: number): string {
  return createHash('sha256').update(text).digest('hex').slice(0, length);
}

export type Post = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string },
) => Promise<{
  ok: boolean;
  status: number;
}>;

export class Traces {
  readonly #config: TraceConfig;
  readonly #post: Post;
  readonly #log: (line: string) => void;
  #lastFailure = '';

  constructor(config: TraceConfig, options: { post?: Post; log?: (line: string) => void } = {}) {
    this.#config = config;
    this.#post =
      options.post ??
      ((url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(EXPORT_TIMEOUT_MS) }) as ReturnType<Post>);
    this.#log = options.log ?? ((line) => console.error(line));
  }

  get origin(): string {
    return new URL(this.#config.url).origin;
  }

  send(spans: Span[]): Promise<void> {
    if (spans.length === 0) return Promise.resolve();
    return this.forward(JSON.stringify(otlp(this.#config.resource, spans)));
  }

  forward(body: string): Promise<void> {
    return this.#post(this.#config.url, {
      method: 'POST',
      headers: { ...this.#config.headers, 'Content-Type': 'application/json' },
      body,
    })
      .then((response) => {
        if (response.ok) this.#lastFailure = '';
        else this.#failed(`the collector answered ${response.status}`);
      })
      .catch((error: unknown) => this.#failed(error instanceof Error ? error.name : 'unknown error'));
  }

  #failed(why: string): void {
    if (why === this.#lastFailure) return;
    this.#lastFailure = why;
    this.#log(`[jarvis] could not send a trace to ${this.origin}: ${why}`);
  }
}

export function otlp(resource: Attributes, spans: Span[]): unknown {
  return {
    resourceSpans: [
      {
        resource: { attributes: keyValues(resource) },
        scopeSpans: [
          {
            scope: { name: 'jarvish' },
            spans: spans.map((span) => ({
              traceId: span.traceId,
              spanId: span.spanId,
              ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
              name: span.name,
              kind: 1,
              startTimeUnixNano: nanos(span.start),
              endTimeUnixNano: nanos(Math.max(span.start, span.end)),
              attributes: keyValues(span.attributes ?? {}),
              events: (span.events ?? []).map((event) => ({
                name: event.name,
                timeUnixNano: nanos(event.at),
                attributes: keyValues(event.attributes ?? {}),
              })),
              status: { code: 0 },
            })),
          },
        ],
      },
    ],
  };
}

function keyValues(attributes: Attributes): { key: string; value: unknown }[] {
  return Object.entries(attributes)
    .filter((entry): entry is [string, AttributeValue] => entry[1] !== undefined)
    .map(([key, value]) => ({ key, value: anyValue(value) }));
}

function anyValue(value: AttributeValue): unknown {
  if (Array.isArray(value)) return { arrayValue: { values: value.map((item) => ({ stringValue: item })) } };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { boolValue: value };
  return Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value };
}

function nanos(ms: number): string {
  return (BigInt(Math.round(ms * 1000)) * 1000n).toString();
}
