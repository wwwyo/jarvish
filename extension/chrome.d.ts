declare namespace chrome {
  export interface Event<Listener> {
    addListener(listener: Listener): void;
  }

  export namespace runtime {
    interface Port {
      postMessage(message: unknown): void;
      disconnect(): void;
      onMessage: Event<(message: unknown) => void>;
      onDisconnect: Event<() => void>;
    }
    const lastError: { message?: string } | undefined;
    function connectNative(application: string): Port;
    function getManifest(): { version: string };
    const onStartup: Event<() => void>;
    const onInstalled: Event<() => void>;
  }

  export namespace alarms {
    function create(name: string, info: { periodInMinutes: number; delayInMinutes?: number }): Promise<void>;
    function clear(name: string): Promise<boolean>;
    const onAlarm: Event<(alarm: { name: string }) => void>;
  }

  export namespace tabs {
    interface Tab {
      id?: number;
      windowId: number;
      groupId: number;
      index: number;
      active: boolean;
      url?: string;
      title?: string;
      status?: string;
    }
    function query(query: {
      active?: boolean;
      windowId?: number;
      groupId?: number;
      lastFocusedWindow?: boolean;
    }): Promise<Tab[]>;
    function get(tabId: number): Promise<Tab>;
    function create(properties: { url: string; active?: boolean; windowId?: number }): Promise<Tab>;
    function update(tabId: number, properties: { url?: string }): Promise<Tab>;
    function remove(tabId: number): Promise<void>;
    function group(options: { tabIds: number | number[]; groupId?: number }): Promise<number>;
    const onUpdated: Event<(tabId: number, change: { status?: string }, tab: Tab) => void>;
  }

  export namespace tabGroups {
    interface TabGroup {
      id: number;
      title?: string;
      windowId: number;
    }
    function update(groupId: number, properties: { title?: string; color?: string }): Promise<TabGroup>;
  }

  export namespace storage {
    namespace session {
      function get(key: string): Promise<Record<string, unknown>>;
      function set(items: Record<string, unknown>): Promise<void>;
      function remove(key: string): Promise<void>;
    }
  }

  export namespace windows {
    interface Window {
      id?: number;
    }
    function getLastFocused(options: { windowTypes: string[] }): Promise<Window>;
  }

  export namespace scripting {
    interface InjectionResult<T> {
      result?: T;
      frameId: number;
    }
    function executeScript<Args extends unknown[], T>(injection: {
      target: { tabId: number; frameIds?: number[] };
      files?: string[];
      func?: (...args: Args) => T | Promise<T>;
      args?: Args;
      world?: 'ISOLATED' | 'MAIN';
    }): Promise<InjectionResult<Awaited<T>>[]>;
  }

  export namespace _debugger {
    interface Debuggee {
      tabId?: number;
    }
    function attach(target: Debuggee, version: string): Promise<void>;
    function detach(target: Debuggee): Promise<void>;
    function sendCommand(target: Debuggee, method: string, params?: object): Promise<unknown>;
    const onDetach: Event<(source: Debuggee, reason: string) => void>;
  }

  export { _debugger as debugger };
}
