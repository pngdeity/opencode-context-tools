// tui.tsx — the occupancy presentation, mounted by a TUI host.
//
// This is a library entrypoint, not a plugin: it has no default export and
// registers no slot. The host imports the components and decides where they go,
// which keeps the ownership rule that a plugin's TUI belongs to that plugin
// while leaving slot registration in one place.
//
// Only the ENTRY file of a TUI plugin has its bare imports resolved at runtime,
// so Solid imports live here and every sibling this file imports is
// node-builtin-free, dependency-free TypeScript (`occupancy-view.ts`,
// `occupancy-read.ts`, `occupancy-theme.ts`, `occupancy-metric.ts`).

/** @jsxImportSource @opentui/solid */
import type { Accessor } from "solid-js";
import { occupancyColor, occupancyLines, occupancySummary } from "./occupancy-view";
import type { Color, Palette } from "./occupancy-theme";
import type { Occupancy } from "./occupancy-metric";

// The sidebar's Context block: heading, meter, last-call line, headroom.
export function ContextBlock(props: { occupancy: Accessor<Occupancy | null>; p: Palette }) {
  const p = props.p;
  const lines = () => occupancyLines(props.occupancy(), p);
  const barColor = (): Color => {
    const value = props.occupancy();
    return occupancyColor(value?.used ?? 0, value?.limit ?? null, p);
  };

  return (
    <box flexDirection="column">
      <text fg={p.text}>
        <b>{lines().label}</b> <span fg={p.muted}>{lines().caption}</span>
      </text>
      <text fg={barColor()}>{`  ${lines().bar}  ${lines().used}${lines().trailing}`}</text>
      <text fg={p.subtle}>{lines().detail}</text>
      <text fg={lines().headroomColor}>{lines().headroom}</text>
    </box>
  );
}

// The prompt footer's occupancy readout, one line.
export function OccupancyFooter(props: { occupancy: Accessor<Occupancy | null>; p: Palette }) {
  return <text fg={props.p.info}>{occupancySummary(props.occupancy())}</text>;
}
