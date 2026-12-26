import { tr } from "../../shared/ja.ts";
const RESIZE_STEP_PX = 12;
export function Grip({
  value,
  set,
  min,
  max,
  vertical = false,
  label,
}: {
  value: number;
  set: (size: number) => void;
  min: number;
  max: number;
  vertical?: boolean;
  label: string;
}) {
  const resize = (size: number) => set(Math.max(min, Math.min(max, size)));
  return (
    <hr
      className={vertical ? "grip vertical" : "grip"}
      aria-label={label}
      aria-orientation={vertical ? "horizontal" : "vertical"}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={`${value} px`}
      tabIndex={0}
      title={`${label} · ${tr("矢印キーで調整、Shift で微調整", "Use arrows to resize, hold Shift for fine adjustment")}`}
      style={{ touchAction: "none", margin: 0, border: 0 }}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 1 : RESIZE_STEP_PX;
        if (e.key === "Home") resize(min);
        else if (e.key === "End") resize(max);
        else if (e.key === (vertical ? "ArrowUp" : "ArrowRight"))
          resize(value + step);
        else if (e.key === (vertical ? "ArrowDown" : "ArrowLeft"))
          resize(value - step);
        else return;
        e.preventDefault();
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const start = vertical ? -e.clientY : e.clientX,
          el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        el.onpointermove = (p) =>
          resize(
            Math.round(value + (vertical ? -p.clientY : p.clientX) - start),
          );
        el.onlostpointercapture = () => {
          el.onpointermove = null;
        };
      }}
    />
  );
}
