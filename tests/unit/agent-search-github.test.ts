import { afterEach, describe, expect, it, vi } from "vitest";
import { shouldSearchAssistantPublicWeb } from "../../packages/contracts/src/assistant-execution.js";
import {
  buildGitHubSearchQueries,
  extractModelCitations,
  filterCitedSources,
  isGitHubRepoQuery,
  searchGitHubRepositories,
} from "../../apps/api/src/modules/workspace/agent-search.js";

describe("public web & GitHub repository search", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("recognizes GitHub repository search phrasing while blocking private queries", () => {
    expect(shouldSearchAssistantPublicWeb("从github搜寻AI导演台仓库代码")).toBe(true);
    expect(shouldSearchAssistantPublicWeb("在GitHub上找一下AI设计审美技能仓库")).toBe(true);
    expect(shouldSearchAssistantPublicWeb("搜寻开源短剧分镜工具")).toBe(true);
    expect(shouldSearchAssistantPublicWeb("从github搜寻我们公司的私有仓库")).toBe(false);
    expect(shouldSearchAssistantPublicWeb("查一下我的店铺库存")).toBe(false);
  });

  it("extracts clean Chinese & English GitHub search queries", () => {
    expect(isGitHubRepoQuery("从github搜寻AI导演台仓库代码")).toBe(true);
    const qs = buildGitHubSearchQueries("从github搜寻AI导演台仓库代码");
    expect(qs.length).toBeGreaterThanOrEqual(2);
    expect(qs[0]).toContain("AI导演台");
    expect(qs.some((q) => q.includes("ai video director"))).toBe(true);
  });

  it("fetches and deduplicates verified GitHub repository metadata ordered by stars", async () => {
    const fetchMock = vi.fn(async (url: string | URL) => {
      const u = String(url);
      if (u.includes("api.github.com/search/repositories")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                full_name: "demo-org/ai-director-studio",
                html_url: "https://github.com/demo-org/ai-director-studio",
                stargazers_count: 1520,
                language: "TypeScript",
                description: "Open-source AI video director and storyboard workbench",
                updated_at: "2026-12-01T10:00:00Z",
              },
              {
                full_name: "bad/unsafe-url",
                html_url: "javascript:alert(1)",
                stargazers_count: 99999,
                language: "JS",
                description: "should be filtered",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const repos = await searchGitHubRepositories(
      "从github搜寻AI导演台仓库代码",
      new AbortController().signal,
    );
    expect(repos).toHaveLength(1);
    expect(repos[0].title).toBe("demo-org/ai-director-studio");
    expect(repos[0].url).toBe("https://github.com/demo-org/ai-director-studio");
    expect(repos[0].meta).toContain("★ 1520");
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("in%3Aname%2Cdescription"))).toBe(true);
    expect(fetchMock.mock.calls.every(([u]) => !String(u).includes("sort=stars"))).toBe(true);
  });

  it("filters citations down to sources actually cited in the reply in order", () => {
    const filtered = filterCitedSources(
      "推荐以下仓库：\n1. shijue-aid/aid-studio\n2. shuyu-labs/BigBanana-AI-Director",
      [
        { title: "noise/unrelated-book", url: "https://github.com/noise/unrelated-book" },
        {
          title: "shuyu-labs/BigBanana-AI-Director",
          url: "https://github.com/shuyu-labs/BigBanana-AI-Director",
        },
        {
          title: "shijue-aid/aid-studio",
          url: "https://github.com/shijue-aid/aid-studio",
        },
      ],
    );
    expect(filtered.map((x) => x.title)).toEqual([
      "shijue-aid/aid-studio",
      "shuyu-labs/BigBanana-AI-Director",
    ]);
  });

  it("extracts citations from both OpenAI annotations and Gemini groundingMetadata", () => {
    const c1 = extractModelCitations({
      choices: [
        {
          message: {
            annotations: [
              {
                type: "url_citation",
                url_citation: { title: "GitHub Repo", url: "https://github.com/a/b" },
              },
            ],
          },
        },
      ],
      candidates: [
        {
          groundingMetadata: {
            groundingChunks: [
              { web: { title: "Docs", uri: "https://docs.example.com/guide" } },
            ],
          },
        },
      ],
    });
    expect(c1).toHaveLength(2);
    expect(c1.map((x) => x.url)).toEqual([
      "https://github.com/a/b",
      "https://docs.example.com/guide",
    ]);
  });
});
