import "server-only";
import { cache } from "react";
import type { Db } from "./types";
import { getDb } from "./db";
import * as q from "./queries";
import { countUnreadAlerts } from "./alerts";

/**
 * The queries bound to the app's database, each run at most once per page render (the layout and the page share
 * results). Every loader returns null when no database is configured.
 */
const withDb = <A extends unknown[], R>(fn: (db: Db, ...args: A) => Promise<R>) =>
  cache(async (...args: A): Promise<R | null> => {
    const db = getDb();
    return db ? fn(db, ...args) : null;
  });

export const loadStatus = withDb(q.getStatus);
export const loadUnreadAlerts = withDb(countUnreadAlerts);
export const loadRegime = withDb(q.getRegime);
export const loadRegimeHistory = withDb(q.getRegimeHistory);
export const loadBreadth = withDb(q.getBreadth);
export const loadExchangeBreadth = withDb(q.getExchangeBreadth);
export const loadIndexSeries = withDb(q.getIndexSeries);
export const loadSectors = withDb(q.getSectors);
export const loadIdeas = withDb(q.getIdeas);
export const loadCallCounts = withDb(q.getCallCounts);
export const loadSignalChanges = withDb(q.getSignalChanges);
export const loadUnusualVolume = withDb(q.getUnusualVolume);
export const loadFilterCounts = withDb(q.getFilterCounts);
export const loadOutcomeSummary = withDb(q.getOutcomeSummary);
export const loadBacktestVerdicts = withDb(q.getBacktestVerdicts);
export const loadStockProfile = withDb(q.getStockProfile);
export const loadStockScore = withDb(q.getStockScore);
export const loadFundamentalsSource = withDb(q.getFundamentalsSource);
export const loadStockSignals = withDb(q.getStockSignals);
export const loadSignalHistory = withDb(q.getSignalHistory);
export const loadStockOutcomes = withDb(q.getStockOutcomes);
export const loadStockBars = withDb(q.getStockBars);
export const loadScannerRows = withDb(q.getScannerRows);
export const loadIndexTable = withDb(q.getIndexTable);
export const loadMovers = withDb(q.getMovers);
export const loadBacktestRuns = withDb(q.getBacktestRuns);
export const loadBacktestRun = withDb(q.getBacktestRun);
export const loadBacktestCurve = withDb(q.getBacktestCurve);
export const loadBacktestYearEnds = withDb(q.getBacktestYearEnds);
export const loadMacro = withDb(q.getMacro);
export const loadMacroNews = withDb(q.getMacroNews);
export const loadNewsFor = withDb(q.getNewsFor);
export const loadStockNews = withDb(q.getStockNews);
export const loadNewsStatus = withDb(q.getNewsStatus);
