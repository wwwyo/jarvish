import { describe, expect, it } from 'vitest';

import { otlp, spanIdOf, traceConfig, traceIdOf, Traces } from '../../wrapper/telemetry.ts';

describe('telemetry', () => {
  it('reads the collector from the standard variables', () => {
    expect(traceConfig({})).toBeNull();
    expect(
      traceConfig(
        {
          OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector.test/api/otel/',
          OTEL_EXPORTER_OTLP_HEADERS: 'Authorization=Basic%20abc,x-team=me',
          OTEL_RESOURCE_ATTRIBUTES: 'deployment.environment=mac',
        },
        'v1',
      ),
    ).toEqual({
      url: 'https://collector.test/api/otel/v1/traces',
      headers: { Authorization: 'Basic abc', 'x-team': 'me' },
      resource: { 'deployment.environment': 'mac', 'service.name': 'jarvish', 'service.version': 'v1' },
    });
    // The traces' own endpoint is used as it is, and their own headers win.
    expect(
      traceConfig({
        OTEL_EXPORTER_OTLP_ENDPOINT: 'https://a.test',
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'https://b.test/traces',
        OTEL_EXPORTER_OTLP_HEADERS: 'k=1',
        OTEL_EXPORTER_OTLP_TRACES_HEADERS: 'k=2',
        OTEL_SERVICE_NAME: 'jarvis-mac',
      }),
    ).toMatchObject({ url: 'https://b.test/traces', headers: { k: '2' }, resource: { 'service.name': 'jarvis-mac' } });
  });

  it('stays off when the owner switched traces off, picked gRPC or named no web address', () => {
    const endpoint = { OTEL_EXPORTER_OTLP_ENDPOINT: 'https://collector.test' };
    expect(traceConfig({ ...endpoint, OTEL_SDK_DISABLED: 'true' })).toBeNull();
    expect(traceConfig({ ...endpoint, OTEL_TRACES_EXPORTER: 'none' })).toBeNull();
    expect(traceConfig({ ...endpoint, OTEL_EXPORTER_OTLP_PROTOCOL: 'grpc' })).toBeNull();
    expect(traceConfig({ OTEL_EXPORTER_OTLP_ENDPOINT: 'file:///tmp/x' })).toBeNull();
    expect(traceConfig({ ...endpoint, OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf' })).not.toBeNull();
  });

  it('gives every part of a turn the same trace', () => {
    expect(traceIdOf('turn-1')).toMatch(/^[0-9a-f]{32}$/);
    expect(traceIdOf('turn-1')).toBe(traceIdOf('turn-1'));
    expect(traceIdOf('turn-1')).not.toBe(traceIdOf('turn-2'));
    expect(spanIdOf('turn-1', 'jarvis.turn')).toMatch(/^[0-9a-f]{16}$/);
  });

  it('writes OTLP JSON', () => {
    expect(
      otlp({ 'service.name': 'jarvish' }, [
        {
          traceId: 'a'.repeat(32),
          spanId: 'b'.repeat(16),
          name: 'jarvis.turn',
          start: 1_000.5,
          end: 2_000,
          attributes: { n: 3, d: 1.5, ok: true, steps: ['Read'], none: undefined },
          events: [{ name: 'first words', at: 1_500 }],
        },
      ]),
    ).toEqual({
      resourceSpans: [
        {
          resource: { attributes: [{ key: 'service.name', value: { stringValue: 'jarvish' } }] },
          scopeSpans: [
            {
              scope: { name: 'jarvish' },
              spans: [
                {
                  traceId: 'a'.repeat(32),
                  spanId: 'b'.repeat(16),
                  name: 'jarvis.turn',
                  kind: 1,
                  startTimeUnixNano: '1000500000',
                  endTimeUnixNano: '2000000000',
                  attributes: [
                    { key: 'n', value: { intValue: '3' } },
                    { key: 'd', value: { doubleValue: 1.5 } },
                    { key: 'ok', value: { boolValue: true } },
                    { key: 'steps', value: { arrayValue: { values: [{ stringValue: 'Read' }] } } },
                  ],
                  events: [{ name: 'first words', timeUnixNano: '1500000000', attributes: [] }],
                  status: { code: 0 },
                },
              ],
            },
          ],
        },
      ],
    });
  });

  it('posts to the collector with its headers and writes each kind of failure once, never the headers', async () => {
    const posted: { url: string; headers: Record<string, string> }[] = [];
    const lines: string[] = [];
    let status = 401;
    const traces = new Traces(
      { url: 'https://collector.test/v1/traces', headers: { Authorization: 'Basic secret' }, resource: {} },
      {
        post: async (url, init) => {
          posted.push({ url, headers: init.headers });
          if (status === 0) throw new TypeError('fetch failed');
          return { ok: status < 300, status };
        },
        log: (line) => lines.push(line),
      },
    );
    const span = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), name: 's', start: 0, end: 1 };
    await traces.send([span]);
    await traces.send([span]);
    status = 0;
    await traces.send([span]);
    status = 200;
    await traces.send([span]);
    await traces.send([]);
    expect(posted).toHaveLength(4);
    expect(posted[0]).toEqual({
      url: 'https://collector.test/v1/traces',
      headers: { Authorization: 'Basic secret', 'Content-Type': 'application/json' },
    });
    expect(lines).toEqual([
      '[jarvis] could not send a trace to https://collector.test: the collector answered 401',
      '[jarvis] could not send a trace to https://collector.test: TypeError',
    ]);
  });
});
