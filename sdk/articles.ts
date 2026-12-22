export interface ArticlesScope {
  siteRoot?: string;
  sceneId: string;
  workspaceId: string;
}
export interface ArticlesConfig {
  wechat: {
    appId: string;
    appSecretSet: boolean;
    siteUrl: string;
    author: string;
    thumbImagePath: string | null;
    openComment: boolean;
    fansCanComment: boolean;
  };
  blog: {
    host: string;
    username: string;
    passwordSet: boolean;
    remoteDir: string;
    sourceDir: string | null;
  };
}

export interface SaveArticlesConfig {
  wechat: {
    appId: string;
    appSecret: string;
    siteUrl: string;
    author: string;
    thumbImagePath: string | null;
    openComment: boolean;
    fansCanComment: boolean;
  };
  blog: {
    host: string;
    username: string;
    password: string;
    remoteDir: string;
    sourceDir: string | null;
    resetHostKey?: boolean;
  };
}

export class ArticlesHttpGateway {
  #fetch: typeof globalThis.fetch;
  #location: Location;

  constructor({
    fetchImpl = globalThis.fetch?.bind(globalThis),
    location = globalThis.location,
  }: {
    fetchImpl?: typeof globalThis.fetch;
    location?: Location;
  } = {}) {
    if (typeof fetchImpl !== "function") throw new Error("Articles gateway requires fetch");
    this.#fetch = fetchImpl;
    this.#location = location;
  }

  async #request(path: string, options: RequestInit = {}): Promise<unknown> {
    const response = await this.#fetch(new URL(path, this.#location.origin).toString(), {
      ...options,
      headers: { "Content-Type": "application/json", ...(options.headers ?? {}) },
    });
    if (!response.ok) {
      let detail = "";
      try {
        const parsed = await response.json();
        detail = parsed?.error?.message || parsed?.error?.code || "";
      } catch {
        // Ignore non-JSON error bodies.
      }
      throw new Error(detail || `articles failed (${response.status})`);
    }
    return response.json();
  }
  async getConfig(scope: ArticlesScope) {
    const url = new URL("/v2/articles/config", this.#location.origin);
    url.searchParams.set("sceneId", scope.sceneId);
    if (scope.siteRoot !== undefined) url.searchParams.set("siteRoot", scope.siteRoot);
    const response = await this.#fetch(url.toString());
    if (!response.ok) throw new Error(`articles failed (${response.status})`);
    return response.json() as Promise<ArticlesConfig>;
  }

  saveConfig(scope: ArticlesScope, config: SaveArticlesConfig) {
    return this.#request("/v2/articles/config", {
      method: "POST",
      body: JSON.stringify({
        sceneId: scope.sceneId,
        siteRoot: scope.siteRoot,
        wechat: {
          appId: config.wechat.appId,
          appSecret: config.wechat.appSecret,
          siteUrl: config.wechat.siteUrl,
          author: config.wechat.author,
          thumbImagePath: config.wechat.thumbImagePath,
          openComment: config.wechat.openComment,
          fansCanComment: config.wechat.fansCanComment,
        },
        blog: {
          host: config.blog.host,
          username: config.blog.username,
          password: config.blog.password,
          remoteDir: config.blog.remoteDir,
          sourceDir: config.blog.sourceDir,
          resetHostKey: config.blog.resetHostKey === true,
        },
      }),
    }) as Promise<{ ok: boolean }>;
  }
  blogPublish(scope: ArticlesScope, confirmedTarget?: Pick<ArticlesConfig["blog"], "host" | "username" | "remoteDir">) {
    return this.#request("/v2/articles/blog/publish", {
      method: "POST",
      body: JSON.stringify({ sceneId: scope.sceneId, siteRoot: scope.siteRoot, confirmedTarget }),
    }) as Promise<{ uploaded: number }>;
  }
}
