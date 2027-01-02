declare module 'localtunnel' {
  interface LocalTunnelOptions {
    port: number;
    subdomain?: string;
    host?: string;
    local_host?: string;
    local_https?: boolean;
    local_cert?: string;
    local_key?: string;
    local_ca?: string;
    allow_invalid_cert?: boolean;
  }

  interface Tunnel {
    url: string;
    clientId?: string;
    cachedUrl?: string;
    close(): void;
    on(event: string, listener: (...args: any[]) => void): this;
  }

  function localtunnel(options: LocalTunnelOptions): Promise<Tunnel>;
  function localtunnel(port: number, options?: Omit<LocalTunnelOptions, 'port'>): Promise<Tunnel>;
  export = localtunnel;
}
