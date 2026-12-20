// A thin track you press or drag, built from React Native's responder system
// so it works the same on the web, desktop and phones.
import { useRef, useState } from "react";
import { View } from "react-native";
import { valueAt } from "./controls.ts";

export interface SliderProps {
  label: string;
  value: number;
  max: number;
  /** How far one accessibility increment moves. */
  step: number;
  /** What a screen reader says for the value, such as "1:05 of 3:20". */
  valueText: string;
  trackColor: string;
  fillColor: string;
  /** Called while dragging. */
  onInput?: (value: number) => void;
  /** Called once, when the press or drag ends. */
  onCommit: (value: number) => void;
}

export function Slider(props: SliderProps) {
  const { label, value, max, step, valueText, trackColor, fillColor, onInput, onCommit } = props;
  const [draft, setDraft] = useState<number | null>(null);
  const width = useRef(0);
  // The track's left edge in page coordinates, found when a press starts.
  const origin = useRef(0);
  const dragging = useRef<number | null>(null);
  const shown = draft ?? value;
  const percent = max > 0 ? Math.min(100, Math.max(0, (shown / max) * 100)) : 0;
  const enabled = max > 0;

  const update = (pageX: number) => {
    const next = valueAt(pageX - origin.current, width.current, max);
    dragging.current = next;
    setDraft(next);
    onInput?.(next);
  };
  const commit = () => {
    const next = dragging.current;
    dragging.current = null;
    setDraft(null);
    if (next !== null) onCommit(next);
  };

  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ min: 0, max: Math.round(max), now: Math.round(shown), text: valueText }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(event) => {
        const delta = event.nativeEvent.actionName === "increment" ? step : -step;
        onCommit(Math.min(max, Math.max(0, value + delta)));
      }}
      onLayout={(event) => {
        width.current = event.nativeEvent.layout.width;
      }}
      onStartShouldSetResponder={() => enabled}
      onMoveShouldSetResponder={() => enabled}
      onResponderTerminationRequest={() => false}
      onResponderGrant={(event) => {
        // The fill ignores touches, so locationX is always measured from the track.
        origin.current = event.nativeEvent.pageX - event.nativeEvent.locationX;
        update(event.nativeEvent.pageX);
      }}
      onResponderMove={(event) => update(event.nativeEvent.pageX)}
      onResponderRelease={commit}
      onResponderTerminate={commit}
      hitSlop={{ top: 6, bottom: 6 }}
      style={{ flex: 1, height: 16, justifyContent: "center" }}
    >
      <View
        pointerEvents="none"
        style={{ height: 4, borderRadius: 2, overflow: "hidden", backgroundColor: trackColor }}
      >
        <View
          style={{
            width: `${percent}%`,
            height: "100%",
            borderRadius: 2,
            backgroundColor: fillColor,
          }}
        />
      </View>
    </View>
  );
}
