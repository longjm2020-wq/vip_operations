import { Card, Empty, Tabs, Tag, Tooltip } from "antd";
import {
  BarChartOutlined,
  DatabaseOutlined,
  AppstoreOutlined,
  ArrowRightOutlined,
  AuditOutlined,
  FundProjectionScreenOutlined,
  InboxOutlined,
  ApiOutlined,
  LockOutlined,
} from "@ant-design/icons";
import { Link, useSearchParams } from "react-router-dom";
import { Header, useCan } from "./shared";
import { VipMonitoringBanner } from "./vip-monitoring-banner";
import "./operations-workspace.css";

const platforms = [
  { key: "vip", label: "唯品会" },
  { key: "taobao", label: "淘宝" },
  { key: "douyin", label: "抖音" },
  { key: "jd", label: "京东" },
  { key: "pinduoduo", label: "拼多多" },
  { key: "channels", label: "视频号" },
  { key: "xiaohongshu", label: "小红书" },
  { key: "kuaishou", label: "快手" },
];
export function OperationsWorkspacePage() {
  const [params, setParams] = useSearchParams(),
    analytics = useCan("analytics.read"),
    selection = useCan("selection.read"),
    products = useCan("product.read"),
    inventory = useCan("inventory.read"),
    vipSettings = useCan("vip.settings");
  const platform = platforms.some((p) => p.key === params.get("platform"))
    ? params.get("platform")!
    : "vip";
  const entries = [
    {
      name: "经营分析",
      href: "/analytics/compass",
      icon: <BarChartOutlined />,
      description: "销售趋势、商品排行与每日经营报告",
      permitted: analytics,
    },
    {
      name: "选款登记",
      href: "/style-selections",
      icon: <DatabaseOutlined />,
      description: "选款资料登记、字段配置与团队协作",
      permitted: selection,
    },
    {
      name: "商品档案",
      href: "/products",
      icon: <AppstoreOutlined />,
      description: "商品资料、字段配置与团队协作",
      permitted: products,
    },
    {
      name: "竞品分析",
      href: "/analytics/competitors",
      icon: <FundProjectionScreenOutlined />,
      description: "品牌对比、价格材质分析与商品 TOP20",
      permitted: analytics,
    },
    {
      name: "库存明细",
      href: "/operations/vip/inventory",
      icon: <InboxOutlined />,
      description: "聚水潭杭州总仓库存、在途数量与经营参考",
      permitted: inventory,
    },
    {
      name: "经营决策",
      href: "/operations/vip/operating-decisions",
      icon: <AuditOutlined />,
      description: "三端经营判断、补货资格与停售决策",
      permitted: products,
    },
  ];
  return (
    <div className="operations-workspace">
      <Header title="运营中心" subtitle="按平台查看运营工具" />
      <Tabs
        aria-label="运营平台"
        activeKey={platform}
        onChange={(key) => setParams({ platform: key })}
        items={platforms}
        tabBarExtraContent={platform === "vip" && vipSettings ? (
          <Tooltip title="唯品会接入">
            <Link
              to="/operations/vip/integration"
              aria-label="唯品会接入"
              className="operations-integration-link"
            >
              <ApiOutlined aria-hidden="true" />
            </Link>
          </Tooltip>
        ) : undefined}
      />
      {platform === "vip" ? (
        <>
          <VipMonitoringBanner />
          <div className="operations-entry-grid">
          {entries.map((entry) => (
            <Link
              key={entry.href}
              to={entry.href}
              aria-label={entry.name}
              className={`operations-entry-link${entry.permitted ? "" : " operations-entry-link--locked"}`}
            >
              <Card hoverable size="small">
                <div className="operations-entry-icon">{entry.icon}</div>
                <div className="operations-entry-copy">
                  <div className="operations-entry-title-row">
                    <h3>{entry.name}</h3>
                    {!entry.permitted && (
                      <Tag
                        className="operations-entry-lock-tag"
                        icon={<LockOutlined />}
                      >
                        需申请权限
                      </Tag>
                    )}
                  </div>
                  <Tooltip title={entry.description} trigger={["hover", "focus"]}>
                    <p tabIndex={0}>{entry.description}</p>
                  </Tooltip>
                </div>
                <ArrowRightOutlined
                  className="operations-entry-arrow"
                  aria-hidden="true"
                />
              </Card>
            </Link>
          ))}
        </div>
        </>
      ) : (
        <div className="operations-platform-empty">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="暂无已配置功能入口"
          />
        </div>
      )}
    </div>
  );
}
