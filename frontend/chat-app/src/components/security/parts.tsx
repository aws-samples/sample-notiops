/** 安全日报页面共用的小部件（只导出组件，react-refresh 的约定）。 */
import { C } from "../inspection/tokens";

/** 区域名一个一块，不在连字符处折行（`ap-` / `southeast-1` 分两行读不了）。 */
export function RegionList({ regions, color = C.muted }: { regions: string[]; color?: string }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "4px 14px", marginTop: 6 }}>
      {regions.map((r) => (
        <span key={r} style={{ fontSize: 12, color, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{r}</span>
      ))}
    </div>
  );
}
