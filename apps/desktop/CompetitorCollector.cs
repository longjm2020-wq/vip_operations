using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace XutiDesktop {
static class CompetitorCollector {
    const string Origin = ShellPolicy.Origin;
    const string CompetitorPath = "/analytics/competitors";

    static readonly string[] SupportedActions = new[] {
        "competitor-collect-ping",
        "competitor-collect-navigate",
        "competitor-collect-read",
        "competitor-collect-focus",
        "competitor-collect-release",
    };

    static readonly string[] AllowedFields = new[] {
        "channel",
        "action",
        "id",
        "runId",
        "url",
    };

    public static bool IsCompetitorPath(string uri) {
        Uri parsed;
        return ShellPolicy.Trusted(uri) &&
            Uri.TryCreate(uri, UriKind.Absolute, out parsed) &&
            parsed.AbsolutePath == CompetitorPath;
    }

    static string DecodeQueryComponent(string raw) {
        return Uri.UnescapeDataString((raw ?? "").Replace('+', ' '));
    }

    static string EncodeQueryComponent(string value) {
        return Uri.EscapeDataString(value ?? "").Replace("%20", "+");
    }

    /// <summary>
    /// 与前端 localCollectorUrl 保持严格一致，仅放行唯品会品牌销量第一页与商品详情页。
    /// </summary>
    public static string NormalizeUrl(string value) {
        if(String.IsNullOrEmpty(value) || value.Length > 2000 || value.Any(Char.IsControl)) return null;
        Uri u;
        if(!Uri.TryCreate(value, UriKind.Absolute, out u)) return null;
        if(u.Scheme != "https" || !u.IsDefaultPort || u.UserInfo.Length > 0) return null;
        if(u.Host == "detail.vip.com" && Regex.IsMatch(u.AbsolutePath, @"^/detail-\d+-\d+\.html$")) {
            return "https://detail.vip.com" + u.AbsolutePath;
        }
        if(u.Host != "category.vip.com" || u.AbsolutePath != "/suggest.php") return null;

        string rawQuery = u.Query;
        if(rawQuery.StartsWith("?", StringComparison.Ordinal)) rawQuery = rawQuery.Substring(1);
        var query = new Dictionary<string, string>(StringComparer.Ordinal);
        if(rawQuery.Length > 0) {
            foreach(string pair in rawQuery.Split('&')) {
                if(pair.Length == 0) continue;
                int eq = pair.IndexOf('=');
                string key = DecodeQueryComponent(eq >= 0 ? pair.Substring(0, eq) : pair);
                string val = DecodeQueryComponent(eq >= 0 ? pair.Substring(eq + 1) : "");
                if(!query.ContainsKey(key)) query[key] = val;
            }
        }

        string orderId, brandSn, keyword, page;
        query.TryGetValue("orderId", out orderId);
        query.TryGetValue("brand_sn", out brandSn);
        query.TryGetValue("keyword", out keyword);
        bool hasPage = query.TryGetValue("page", out page);

        if(orderId != "6") return null;
        if(String.IsNullOrEmpty(brandSn) || !Regex.IsMatch(brandSn, @"^\d{1,20}$")) return null;
        if(String.IsNullOrEmpty(keyword)) return null;
        if(hasPage && page != "1") return null;

        return "https://category.vip.com/suggest.php?keyword=" +
            EncodeQueryComponent(keyword) +
            "&orderId=6&brand_sn=" +
            EncodeQueryComponent(brandSn);
    }

    public static void ValidateMessage(Dictionary<string, object> d, string action, string source, string current) {
        if(!SupportedActions.Contains(action)) throw new Exception("不支持的竞品采集请求");
        if(action != "competitor-collect-release") {
            if(!IsCompetitorPath(source) || !IsCompetitorPath(current)) {
                throw new Exception("竞品采集仅可在竞品分析页面调用");
            }
        }
        if(d.Keys.Any(k => !AllowedFields.Contains(k))) throw new Exception("请求无效");
        Guid id, runId;
        if(!Guid.TryParseExact(AssistantForm.S(d, "id"), "D", out id)) throw new Exception("请求无效");
        if(!Guid.TryParseExact(AssistantForm.S(d, "runId"), "D", out runId)) throw new Exception("任务无效");
        if(action == "competitor-collect-navigate") {
            if(!(d.ContainsKey("url") && d["url"] is string && NormalizeUrl((string)d["url"]) != null)) {
                throw new Exception("只支持指定品牌销量第一页和唯品会商品详情页");
            }
        } else if(d.ContainsKey("url")) {
            throw new Exception("请求无效");
        }
    }

    /// <summary>
    /// 构建在唯品会公开页面执行只读采集的固定脚本，不接触 Cookie 或发送任何网络请求。
    /// </summary>
    public static string BuildReadScript(string expectedUrl) {
        string serializedUrl = new JavaScriptSerializer().Serialize(expectedUrl ?? "");
        return @"(() => {
  const expectedUrl = " + serializedUrl + @";
  function allowedUrl(value) {
    if (typeof value !== 'string' || value.length > 2000) return null;
    try {
      const u = new URL(value);
      if (u.protocol !== 'https:' || u.port || u.username || u.password) return null;
      if (u.hostname === 'detail.vip.com' && /^\/detail-\d+-\d+\.html$/.test(u.pathname)) {
        return u.origin + u.pathname;
      }
      if (
        u.hostname !== 'category.vip.com' ||
        u.pathname !== '/suggest.php' ||
        u.searchParams.get('orderId') !== '6' ||
        !/^\d{1,20}$/.test(u.searchParams.get('brand_sn') || '') ||
        !u.searchParams.get('keyword') ||
        (u.searchParams.has('page') && u.searchParams.get('page') !== '1')
      ) return null;
      const q = new URLSearchParams({
        keyword: u.searchParams.get('keyword'),
        orderId: '6',
        brand_sn: u.searchParams.get('brand_sn')
      });
      return u.origin + u.pathname + '?' + q;
    } catch {
      return null;
    }
  }
  function collect(input) {
    const doc = document, href = input.href, observedAt = input.observedAt;
    const url = new URL(href);
    const text = (selector, root = doc) => root.querySelector(selector)?.textContent?.trim() || '';
    const number = (s) => {
      const value = s.replace(/[,¥￥\s]/g, '');
      return /^\d+(\.\d+)?$/.test(value) ? Number(value) : null;
    };
    const image = (value) => (value ? new URL(value, href).href : null);
    const date = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(new Date(observedAt));
    if (url.hostname === 'category.vip.com' && url.pathname === '/suggest.php') {
      if (url.searchParams.get('orderId') !== '6' || !url.searchParams.get('brand_sn')) {
        throw Error('请先点击品牌筛选中的目标品牌，再选择「销量」排序，等待商品加载后采集。');
      }
      const offset = (Number(url.searchParams.get('page') || 1) - 1) * 120;
      const anchors = Array.from(doc.querySelectorAll('a[href*=""detail-""]')).filter((a) =>
        a.querySelector('.c-goods-item__name')
      );
      const products = anchors.map((a, i) => ({
        productId: a.href.match(/-(\d+)\.html/)?.[1] || '',
        title: text('.c-goods-item__name', a),
        styleCode: '',
        productUrl: new URL(a.getAttribute('href'), href).href.split('?')[0],
        imageUrl: image(
          a.querySelector('.J-goods-item__img')?.getAttribute('data-original') ||
          a.querySelector('.J-goods-item__img')?.getAttribute('src')
        ),
        salePrice: number(text('.J-goods-item__sale-price', a)),
        marketPrice: number(text('.J-goods-item__market-price', a)),
        publicRank: offset + i + 1,
        salesCount: null,
        category: '',
        materialInfo: '',
        materialTags: [],
        seasons: [],
        detailVerified: false,
        detailObservedAt: null
      }));
      if (!products.length) throw Error('尚未读取到商品，请等待加载完成后重试。');
      return {
        kind: 'LIST',
        brandName: url.searchParams.get('keyword') || '',
        source: 'PUBLIC_RANK',
        asOfDate: date,
        periodStart: null,
        periodEnd: null,
        sourceUrl: url.href,
        scope: '品牌销量排序第' + (Math.floor(offset / 120) + 1) + '页已加载的' + products.length + '款商品',
        products
      };
    }
    if (url.hostname === 'detail.vip.com' && /^\/detail-\d+-\d+\.html$/.test(url.pathname)) {
      const props = {};
      doc.querySelectorAll('.dc-table-tit').forEach((th) => {
        props[(th.textContent || '').replace(/[：:\s]/g, '')] = th.nextElementSibling?.textContent?.trim() || '';
      });
      const title = text('.pib-title-detail'), brandName = text('.J_brandName');
      if (!title || !brandName || !Object.keys(props).length) {
        throw Error('商品详情或规格参数尚未加载，请打开「规格参数」后再采集。');
      }
      const season = props['适用季节'] || '';
      const product = {
        productId: url.pathname.match(/-(\d+)\.html$/)[1],
        title,
        styleCode: text('#J_detail_barCode').replace(/^商品编码[：:]\s*/, ''),
        productUrl: url.origin + url.pathname,
        imageUrl: image(doc.querySelector('.J-mer-bigImgZoom')?.getAttribute('href')),
        salePrice: number(text('.sp-price')),
        marketPrice: number(text('.marketPrice')),
        publicRank: null,
        salesCount: null,
        category: props['主款式'] || props['品类'] || '',
        materialInfo: props['详细材质信息'] || props['材质成分'] || props['面料'] || '',
        materialTags: [],
        seasons: season.includes('四季')
          ? ['春', '夏', '秋', '冬']
          : ['春', '夏', '秋', '冬'].filter((x) => season.includes(x)),
        detailVerified: true,
        detailObservedAt: observedAt
      };
      return { kind: 'DETAILS', brandName, products: [product] };
    }
    throw Error('请在唯品会品牌销量排序页或商品详情页使用采集工具。');
  }
  const bodyText = document.body?.innerText || '';
  const visible = (el) => !!(el && el.offsetWidth && el.offsetHeight);
  if (location.hostname === 'passport.vip.com' || /^(扫码登录|账户登录)$/m.test(bodyText)) {
    return { status: 'LOGIN', note: '请在唯品会页面完成登录后继续' };
  }
  if (
    /验证|captcha/i.test(location.pathname) ||
    /请输入图中的.*字符|请完成.*验证|拖动.*滑块/.test(bodyText) ||
    Array.from(document.querySelectorAll('input[placeholder*=""验证码""]')).some(visible)
  ) {
    return { status: 'VERIFY', note: '唯品会要求验证，请亲自在采集窗口处理后继续' };
  }
  if (allowedUrl(location.href) !== expectedUrl) {
    return { status: 'ERROR', note: '页面跳转到其他商品或品牌，已停止读取' };
  }
  try {
    const data = collect({ href: location.href, observedAt: new Date().toISOString() });
    if (data.kind === 'LIST' && data.products.length < 50) {
      window.scrollBy({ top: 700, behavior: 'instant' });
    }
    return { status: 'READY', data };
  } catch (error) {
    return { status: 'WAIT', note: error instanceof Error ? error.message : '商品数据尚未加载' };
  }
})()";
    }

    public static void SelfTest() {
        string listUrl = "https://category.vip.com/suggest.php?keyword=%E5%BA%8F%E7%BC%87&orderId=6&brand_sn=10204477";
        if(NormalizeUrl(listUrl + "&page=1&tracking=ignored") != listUrl) {
            throw new Exception("Competitor URL normalization failed for valid list URL");
        }
        string spacedList = NormalizeUrl("https://category.vip.com/suggest.php?keyword=MAX%20CO&orderId=6&brand_sn=10204477");
        if(spacedList != "https://category.vip.com/suggest.php?keyword=MAX+CO&orderId=6&brand_sn=10204477") {
            throw new Exception("Competitor URL space encoding mismatch: " + spacedList);
        }
        string detailUrl = "https://detail.vip.com/detail-123-456.html";
        if(NormalizeUrl(detailUrl + "?from=top") != detailUrl) {
            throw new Exception("Competitor URL normalization failed for detail URL");
        }
        foreach(string bad in new[] {
            listUrl + "&page=2",
            listUrl.Replace("orderId=6", "orderId=0"),
            "https://evil.test/",
            "https://detail.vip.com.evil.test/detail-1-1.html",
            "https://user@detail.vip.com/detail-1-1.html",
            "https://detail.vip.com:8443/detail-1-1.html",
            "http://detail.vip.com/detail-1-1.html",
            "https://category.vip.com/suggest.php?orderId=6&brand_sn=10204477",
        }) {
            if(NormalizeUrl(bad) != null) throw new Exception("Invalid competitor URL accepted: " + bad);
        }

        var j = new JavaScriptSerializer();
        string compOrigin = Origin + CompetitorPath;
        string runId = Guid.NewGuid().ToString("D");
        ValidateMessage(
            AssistantForm.D(j.DeserializeObject(j.Serialize(new {
                channel = "xuti-desktop",
                action = "competitor-collect-navigate",
                id = Guid.NewGuid().ToString("D"),
                runId,
                url = detailUrl,
            }))),
            "competitor-collect-navigate",
            compOrigin,
            compOrigin
        );
        ValidateMessage(
            AssistantForm.D(j.DeserializeObject(j.Serialize(new {
                channel = "xuti-desktop",
                action = "competitor-collect-release",
                id = Guid.NewGuid().ToString("D"),
                runId,
            }))),
            "competitor-collect-release",
            Origin + "/products",
            Origin + "/products"
        );
        bool rejected = false;
        try {
            ValidateMessage(
                AssistantForm.D(j.DeserializeObject(j.Serialize(new {
                    channel = "xuti-desktop",
                    action = "competitor-collect-ping",
                    id = Guid.NewGuid().ToString("D"),
                    runId,
                }))),
                "competitor-collect-ping",
                Origin + "/my-workspace",
                Origin + "/my-workspace"
            );
        } catch { rejected = true; }
        if(!rejected) throw new Exception("Competitor collector accepted non-competitor route");

        rejected = false;
        try {
            ValidateMessage(
                AssistantForm.D(j.DeserializeObject(j.Serialize(new {
                    channel = "xuti-desktop",
                    action = "competitor-collect-ping",
                    id = Guid.NewGuid().ToString("D"),
                    runId,
                    extra = "bad",
                }))),
                "competitor-collect-ping",
                compOrigin,
                compOrigin
            );
        } catch { rejected = true; }
        if(!rejected) throw new Exception("Competitor collector accepted unknown field");

        string script = BuildReadScript(detailUrl);
        if(String.IsNullOrWhiteSpace(script) || script.Contains("document.cookie") || script.Contains("fetch(")) {
            throw new Exception("Competitor read script integrity check failed");
        }
    }
}
}
