import type { Prediction } from "./ledger";
import { buildModelTracking, type ModelTrackingReport } from "./model-tracking";
import { buildModelGovernance, type ModelGovernorReport } from "./model-governor";
import { buildAutopsy, type AutopsySummary } from "./loss-autopsy";

export interface ModelBotReport extends ModelTrackingReport {
  governance: ModelGovernorReport;
  autopsy: AutopsySummary;
}

/** One combined read of the model-bot: accuracy tracking plus the trust it currently places in itself. */
export function buildModelBotReport(
  rows: Prediction[],
  now = new Date(),
  opts: { windowDays?: number; minSample?: number } = {},
): ModelBotReport {
  return {
    ...buildModelTracking(rows, now, opts),
    governance: buildModelGovernance(rows, now, opts),
    autopsy: buildAutopsy(rows, now, opts.windowDays ?? 30),
  };
}
