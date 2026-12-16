import React from "react";
import { RiskThresholds, Tle } from "@/lib/types";

export interface CollisionPanelProps {
  positionsRef: React.MutableRefObject<Float32Array>;
  velocitiesRef?: React.MutableRefObject<Float32Array>;
  snapshotSimTimeRef?: React.MutableRefObject<number>;
  totalObjects?: number;
  tles?: Tle[];
  selectedPair?: [number, number] | null;
  onSelectPair?: (pair: [number, number] | null) => void;
  onSelectEvent?: (event: { objectA: number; objectB: number }) => void;
  onRiskThresholdsChange?: (thresholds: RiskThresholds) => void;
  onEventsChange?: (
    events: Array<{
      objectA: number;
      objectB: number;
      distance: number;
      riskLevel: "high" | "medium" | "low";
    }>
  ) => void;
  isOpen?: boolean;
  onClose?: () => void;
}

declare function CollisionPanel(props: CollisionPanelProps): React.JSX.Element | null;
export default CollisionPanel;
