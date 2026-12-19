import { Candle, SignalAccuracyStats, SignalAlert, SignalRuleConfig, TickerQuote } from '../types/trading';
import {
  computeVolumeOutlierMetrics,
  enrichCandlesWithIndicators,
  getStrategyResolution,
  getStrategyTimeframeLabel,
  isGoldTicker,
} from '../utils/indicators';
import { marketDataService } from './marketDataService';

export const DEFAULT_RULES: SignalRuleConfig[] = [
  {
    id: 'rule-ichimoku-bb-vol-stocks',
    name: 'Stocks: Ichimoku + BB + Vol MA(20) (1-HR)',
    category: 'ichimoku_confluence',
    enabled: true,
    direction: 'BULLISH',
    description:
      'Stocks 1-HR Strategy — Indicators: Ichimoku (9,26,52,26), Bollinger Bands (20,2), Volume MA(20). BUY when Bar touches Upper BB, Tenkan & Kijun > Mid BB, and Green Vol > MA(20). SELL when Bar touches Lower BB, Tenkan & Kijun < Mid BB, and Vol > MA(20). SL: Outlier opposite-color volume > MA(20) exceeding prior same-side volume.',
    params: {
      tenkanPeriod: 9,
      kijunPeriod: 26,
      senkouBPeriod: 52,
      bbPeriod: 20,
      bbStdDev: 2,
      volumeMaPeriod: 20,
      outlierLookbackBars: 20,
      timeframe: '1HR',
      requireVolumeConfirmation: true,
    },
  },
  {
    id: 'rule-ichimoku-bb-vol-xauusd',
    name: 'XAUUSD: Ichimoku + BB + Vol MA(20) (15-MIN)',
    category: 'ichimoku_confluence',
    enabled: true,
    direction: 'BULLISH',
    description:
      'Gold 15-MIN Strategy — Indicators: Ichimoku (9,26,52,26), Bollinger Bands (20,2), Volume MA(20). BUY when Bar touches Upper BB, Tenkan & Kijun > Mid BB, and Green Vol > MA(20). SELL when Bar touches Lower BB, Tenkan & Kijun < Mid BB, and Vol > MA(20). SL: Outlier opposite-color volume > MA(20) exceeding prior same-side volume.',
    params: {
      tenkanPeriod: 9,
      kijunPeriod: 26,
      senkouBPeriod: 52,
      bbPeriod: 20,
      bbStdDev: 2,
      volumeMaPeriod: 20,
      outlierLookbackBars: 20,
      timeframe: '15M',
      requireVolumeConfirmation: true,
    },
  },
];

export const DEFAULT_SIGNAL_RULES = DEFAULT_RULES;

export interface ConfluenceEvaluationResult {
  ticker: string;
  strategyTimeframe: '15M' | '1-HR';
  isMasterEntryTriggered: boolean; // Strict BUY signal (3/3: Bar touches Upper BB + T/K > Mid BB + Green Vol > MA20)
  isMasterExitTriggered: boolean;  // Strict SELL signal (3/3: Bar touches Lower BB + T/K < Mid BB + Vol > MA20)
  isFreshTrendInception: boolean;
  isActivelyRidingTrend: boolean;

  // === NEW STRATEGY: Ichimoku (default) + BB (20, 2) + Vol MA (20) ===
  upperBB: number;
  midBB: number;
  lowerBB: number;
  barHigh: number;
  barLow: number;
  barOpen: number;
  barVolume: number;
  volMA20: number;
  volumeRatio: number;
  isGreenCandle: boolean;

  // BUY Conditions (3 rules)
  touchedUpperBB: boolean;         // 1. Bar touches Upper BB (high >= upperBB)
  tkAboveMidBB: boolean;           // 2. Ichimoku T/K both > Mid BB (tenkan > midBB && kijun > midBB)
  volGreenAboveMA: boolean;        // 3. Green Vol > MA(20) (close >= open && volume > volMA20)
  buyRulesPassedCount: number;     // 0 to 3

  // SELL Conditions (3 rules)
  touchedLowerBB: boolean;         // 1. Bar touches Lower BB (low <= lowerBB)
  tkBelowMidBB: boolean;           // 2. Ichimoku T/K both < Mid BB (tenkan < midBB && kijun < midBB)
  volAboveMA: boolean;             // 3. Vol > MA(20) (volume > volMA20)
  sellRulesPassedCount: number;    // 0 to 3

  // Outlier Volume Stop Loss Rules
  maxPrevGreenVol: number;
  maxPrevRedVol: number;
  buyOutlierRedVolSL: boolean;     // BUY SL: Red bar vol > MA(20) AND > previous Green Vols
  sellOutlierGreenVolSL: boolean;  // SELL SL: Green bar vol > MA(20) AND > previous Red Vols
  buyOutlierSLPrice: number;       // SL reference price (low of red outlier bar, or latest bar low)
  sellOutlierSLPrice: number;      // SL reference price (high of green outlier bar, or latest bar high)
  lastBuyOutlierTime: string;
  lastSellOutlierTime: string;

  // Unified fields
  entryDailyTkCross: boolean;
  entry1hTkBullish: boolean;
  entry1hPriceAboveCloud: boolean;
  entry1hTkAboveCloud: boolean;
  entry1hChikouBullish: boolean;
  entry1hFutureCloudBullish: boolean;
  entry1hKumoClearance: boolean;
  entry1hVolumeConfirmed: boolean;
  candleRvol: number;
  totalPillarsPassed: number; // 0 to 3 (BUY rules passed)

  // Stop Loss / Exit Status
  hasReversalCross: boolean;
  reversalCrossBarClose: number;
  exitTriggerPrice: number;
  isExitTriggered: boolean;
  exitConfirmationStatus: string;

  // Near Buy / Near Sell (2 of 3 rules met)
  isAlmostBuy: boolean;
  almostBuyMissingCount: number;
  almostBuyMissingConditions: string[];
  isAlmostExit: boolean;
  almostExitMissingConditions: string[];

  // Trend stage & summary
  trendStage:
    | 'TREND_INCEPTION'
    | 'RIDING_TREND'
    | 'PULLBACK_TEST'
    | 'TREND_BROKEN'
    | 'CONSOLIDATION'
    | 'NEUTRAL'
    | 'APPROACHING_BUY'
    | 'APPROACHING_SELL';
  trendStrengthScore: number; // 0 to 100%
  barsInTrend: number;
  trendActionAdvice: string;

  // Candle metadata
  closedCandleIndex: number;
  closedCandleTime: string;
  closedCandleClose: number;
  liveCandleTime: string;
  liveCandlePrice: number;

  // Backward-compatible legacy flags
  entryTkBullishCross: boolean;
  entryTenkanAboveCloud: boolean;
  entryKijunAboveCloud: boolean;
  entryChikouBullish: boolean;
  entryFutureCloudBullish: boolean;
  entryStochBullish: boolean;
  entryCciBullish: boolean;
  entryNoChopAboveCloud: boolean;
  entryPassedCount: number;

  exitTkBearishCross: boolean;
  exitTenkanBelowCloud: boolean;
  exitKijunBelowCloud: boolean;
  exitChikouBearish: boolean;
  exitStochBearish: boolean;
  exitCciBearish: boolean;
  exitNoChopBelowCloud: boolean;
  exitPassedCount: number;

  trendMet: boolean;
  stochMet: boolean;
  cciMet: boolean;
  conditionsPassedCount: number;

  // Exact indicator values on closed bar
  currentPrice: number;
  tenkan: number;
  kijun: number;
  cloudTop: number;
  cloudBottom: number;
  senkouA: number;
  senkouB: number;
  futureSenkouA: number;
  futureSenkouB: number;
  close26Ago: number;
  stochK: number;
  stochD: number;
  cci: number;

  tkCrossoverStopLoss?: number;
  isInCloudConsolidation: boolean;

  trendSummary: string;
  chikouSummary: string;
  futureCloudSummary: string;
  stochSummary: string;
  cciSummary: string;
  entrySummary: string;
  exitSummary: string;
  confluenceReason: string;
}

/**
 * Evaluates the user's strategy on the last fully completed candle (index length - 2):
 *
 * Indicators (exact defaults):
 *   - Ichimoku Kinko Hyo: (9, 26, 52, 26)
 *   - Bollinger Bands: (20, 2.0)
 *   - Volume MA: length = 20
 *
 * Timeframes:
 *   - XAUUSD / GOLD: 15-MIN
 *   - Stocks: 1-HR
 *
 * BUY (3/3):
 *   1. Bar touches Upper BB (high >= upperBB)
 *   2. Ichimoku Tenkan & Kijun both > Mid BB
 *   3. Green candle volume > Vol MA(20)
 *   SL: Red volume is > MA(20) AND greater than previous Green volumes (outlier)
 *
 * SELL (3/3):
 *   1. Bar touches Lower BB (low <= lowerBB)
 *   2. Ichimoku Tenkan & Kijun both < Mid BB
 *   3. Volume > Vol MA(20)
 *   SL: Green volume is > MA(20) AND greater than previous Red volumes (outlier)
 */
export function evaluateConfluenceDetails(
  ticker: string,
  rawCandles: Candle[],
  ruleParams?: SignalRuleConfig['params'],
  _rawMacroCandles?: Candle[]
): ConfluenceEvaluationResult {
  const tfLabel = getStrategyTimeframeLabel(ticker);
  const candles = enrichCandlesWithIndicators(rawCandles);

  const defaultRes: ConfluenceEvaluationResult = {
    ticker,
    strategyTimeframe: tfLabel,
    isMasterEntryTriggered: false,
    isMasterExitTriggered: false,
    isFreshTrendInception: false,
    isActivelyRidingTrend: false,
    upperBB: 0,
    midBB: 0,
    lowerBB: 0,
    barHigh: 0,
    barLow: 0,
    barOpen: 0,
    barVolume: 0,
    volMA20: 0,
    volumeRatio: 1,
    isGreenCandle: true,
    touchedUpperBB: false,
    tkAboveMidBB: false,
    volGreenAboveMA: false,
    buyRulesPassedCount: 0,
    touchedLowerBB: false,
    tkBelowMidBB: false,
    volAboveMA: false,
    sellRulesPassedCount: 0,
    maxPrevGreenVol: 0,
    maxPrevRedVol: 0,
    buyOutlierRedVolSL: false,
    sellOutlierGreenVolSL: false,
    buyOutlierSLPrice: 0,
    sellOutlierSLPrice: 0,
    lastBuyOutlierTime: '',
    lastSellOutlierTime: '',
    entryDailyTkCross: false,
    entry1hTkBullish: false,
    entry1hPriceAboveCloud: false,
    entry1hTkAboveCloud: false,
    entry1hChikouBullish: false,
    entry1hFutureCloudBullish: false,
    entry1hKumoClearance: false,
    entry1hVolumeConfirmed: false,
    candleRvol: 1,
    totalPillarsPassed: 0,
    hasReversalCross: false,
    reversalCrossBarClose: 0,
    exitTriggerPrice: 0,
    isExitTriggered: false,
    exitConfirmationStatus: 'INITIALIZING',
    isAlmostBuy: false,
    almostBuyMissingCount: 0,
    almostBuyMissingConditions: [],
    isAlmostExit: false,
    almostExitMissingConditions: [],
    trendStage: 'NEUTRAL',
    trendStrengthScore: 0,
    barsInTrend: 0,
    trendActionAdvice: `Awaiting ${tfLabel} market feed initialization`,
    closedCandleIndex: -1,
    closedCandleTime: '',
    closedCandleClose: 0,
    liveCandleTime: '',
    liveCandlePrice: 0,
    entryTkBullishCross: false,
    entryTenkanAboveCloud: false,
    entryKijunAboveCloud: false,
    entryChikouBullish: false,
    entryFutureCloudBullish: false,
    entryStochBullish: false,
    entryCciBullish: false,
    entryNoChopAboveCloud: false,
    entryPassedCount: 0,
    exitTkBearishCross: false,
    exitTenkanBelowCloud: false,
    exitKijunBelowCloud: false,
    exitChikouBearish: false,
    exitStochBearish: false,
    exitCciBearish: false,
    exitNoChopBelowCloud: false,
    exitPassedCount: 0,
    trendMet: false,
    stochMet: false,
    cciMet: false,
    conditionsPassedCount: 0,
    currentPrice: 0,
    tenkan: 0,
    kijun: 0,
    cloudTop: 0,
    cloudBottom: 0,
    senkouA: 0,
    senkouB: 0,
    futureSenkouA: 0,
    futureSenkouB: 0,
    close26Ago: 0,
    stochK: 50,
    stochD: 50,
    cci: 0,
    tkCrossoverStopLoss: 0,
    isInCloudConsolidation: false,
    trendSummary: `Insufficient data for ${tfLabel} Ichimoku + BB + Vol MA(20)`,
    chikouSummary: 'Awaiting data',
    futureCloudSummary: 'Awaiting data',
    stochSummary: 'Awaiting data',
    cciSummary: 'Awaiting data',
    entrySummary: 'Awaiting closed candle data',
    exitSummary: 'Awaiting closed candle data',
    confluenceReason: `Awaiting ${tfLabel} market feed initialization`,
  };

  if (!candles || candles.length < 22) {
    return defaultRes;
  }

  // Strictly evaluate on the last fully completed candle (index length - 2)
  const closedIndex = candles.length >= 2 ? candles.length - 2 : candles.length - 1;
  const liveIndex = candles.length - 1;
  const closedCandle = candles[closedIndex];
  const liveCandle = candles[liveIndex];

  const livePrice = liveCandle.close;
  const closedClose = closedCandle.close;
  const barHigh = closedCandle.high;
  const barLow = closedCandle.low;
  const barOpen = closedCandle.open;
  const barVolume = closedCandle.volume ?? 0;

  const tenkan = closedCandle.tenkan ?? closedClose;
  const kijun = closedCandle.kijun ?? closedClose;
  const senkouA = closedCandle.senkouA ?? closedClose;
  const senkouB = closedCandle.senkouB ?? closedClose;
  const cloudTop = closedCandle.cloudTop ?? Math.max(senkouA, senkouB);
  const cloudBottom = closedCandle.cloudBottom ?? Math.min(senkouA, senkouB);
  const futureSenkouA = closedCandle.futureSenkouA ?? (tenkan + kijun) / 2;
  const futureSenkouB = closedCandle.futureSenkouB ?? kijun;
  const close26Ago = closedIndex >= 26 ? candles[closedIndex - 26].close : (closedCandle.close26Ago ?? closedClose);

  const midBB = closedCandle.middleBB ?? closedCandle.sma20 ?? closedClose;
  const upperBB = closedCandle.upperBB ?? closedClose;
  const lowerBB = closedCandle.lowerBB ?? closedClose;

  const lookback = ruleParams?.outlierLookbackBars ?? 20;
  const volMetrics = computeVolumeOutlierMetrics(candles, closedIndex, lookback);

  // =========================================================================
  // BUY RULES (ALL 3 MUST PASS):
  //   1. BAR touches UP BB (high >= upperBB)
  //   2. Ichimoku T/K is above MID BB (tenkan > midBB && kijun > midBB)
  //   3. Vol Green is above MA (close >= open && volume > volMA20)
  // =========================================================================
  const touchedUpperBB = upperBB > 0 && barHigh >= upperBB;
  const tkAboveMidBB = tenkan > midBB && kijun > midBB;
  const volGreenAboveMA = volMetrics.volGreenAboveMA;
  const buyRulesPassedCount =
    (touchedUpperBB ? 1 : 0) + (tkAboveMidBB ? 1 : 0) + (volGreenAboveMA ? 1 : 0);
  const isMasterEntryTriggered = buyRulesPassedCount === 3;

  // =========================================================================
  // SELL RULES (ALL 3 MUST PASS):
  //   1. BAR touches DOWN BB (low <= lowerBB)
  //   2. Ichimoku T/K is below MID BB (tenkan < midBB && kijun < midBB)
  //   3. Vol is above MA (volume > volMA20)
  // =========================================================================
  const touchedLowerBB = lowerBB > 0 && barLow <= lowerBB;
  const tkBelowMidBB = tenkan < midBB && kijun < midBB;
  const volAboveMA = volMetrics.volAboveMA;
  const sellRulesPassedCount =
    (touchedLowerBB ? 1 : 0) + (tkBelowMidBB ? 1 : 0) + (volAboveMA ? 1 : 0);
  const isMasterExitTriggered = sellRulesPassedCount === 3;

  // =========================================================================
  // STOP LOSS (OUTLIER VOLUME):
  //   BUY SL  = Red bar with Volume > MA(20) AND > previous Green bar volumes
  //   SELL SL = Green bar with Volume > MA(20) AND > previous Red bar volumes
  // =========================================================================
  const buyOutlierRedVolSL = volMetrics.isRedOutlierSL;
  const sellOutlierGreenVolSL = volMetrics.isGreenOutlierSL;

  // Scan back up to 20 closed bars to surface the most recent outlier SL bar price
  let buyOutlierSLPrice = buyOutlierRedVolSL ? barLow : 0;
  let lastBuyOutlierTime = buyOutlierRedVolSL ? closedCandle.time : '';
  if (!buyOutlierRedVolSL) {
    for (let i = closedIndex - 1; i >= Math.max(1, closedIndex - lookback); i--) {
      const m = computeVolumeOutlierMetrics(candles, i, lookback);
      if (m.isRedOutlierSL) {
        buyOutlierSLPrice = candles[i].low;
        lastBuyOutlierTime = candles[i].time;
        break;
      }
    }
  }

  let sellOutlierSLPrice = sellOutlierGreenVolSL ? barHigh : 0;
  let lastSellOutlierTime = sellOutlierGreenVolSL ? closedCandle.time : '';
  if (!sellOutlierGreenVolSL) {
    for (let i = closedIndex - 1; i >= Math.max(1, closedIndex - lookback); i--) {
      const m = computeVolumeOutlierMetrics(candles, i, lookback);
      if (m.isGreenOutlierSL) {
        sellOutlierSLPrice = candles[i].high;
        lastSellOutlierTime = candles[i].time;
        break;
      }
    }
  }

  const missingBuyConditions: string[] = [];
  if (!touchedUpperBB) missingBuyConditions.push(`Bar high ($${barHigh.toFixed(2)}) < Upper BB ($${upperBB.toFixed(2)})`);
  if (!tkAboveMidBB) {
    if (tenkan <= midBB && kijun <= midBB) {
      missingBuyConditions.push(`T ($${tenkan.toFixed(2)}) & K ($${kijun.toFixed(2)}) <= Mid BB ($${midBB.toFixed(2)})`);
    } else if (tenkan <= midBB) {
      missingBuyConditions.push(`Tenkan ($${tenkan.toFixed(2)}) <= Mid BB ($${midBB.toFixed(2)})`);
    } else {
      missingBuyConditions.push(`Kijun ($${kijun.toFixed(2)}) <= Mid BB ($${midBB.toFixed(2)})`);
    }
  }
  if (!volGreenAboveMA) {
    if (!volMetrics.isGreen) {
      missingBuyConditions.push('Candle is Red (requires Green bar)');
    } else {
      missingBuyConditions.push(`Vol (${Math.round(barVolume).toLocaleString()}) <= MA20 (${Math.round(volMetrics.volMA20).toLocaleString()})`);
    }
  }

  const missingSellConditions: string[] = [];
  if (!touchedLowerBB) missingSellConditions.push(`Bar low ($${barLow.toFixed(2)}) > Lower BB ($${lowerBB.toFixed(2)})`);
  if (!tkBelowMidBB) {
    if (tenkan >= midBB && kijun >= midBB) {
      missingSellConditions.push(`T ($${tenkan.toFixed(2)}) & K ($${kijun.toFixed(2)}) >= Mid BB ($${midBB.toFixed(2)})`);
    } else if (tenkan >= midBB) {
      missingSellConditions.push(`Tenkan ($${tenkan.toFixed(2)}) >= Mid BB ($${midBB.toFixed(2)})`);
    } else {
      missingSellConditions.push(`Kijun ($${kijun.toFixed(2)}) >= Mid BB ($${midBB.toFixed(2)})`);
    }
  }
  if (!volAboveMA) {
    missingSellConditions.push(`Vol (${Math.round(barVolume).toLocaleString()}) <= MA20 (${Math.round(volMetrics.volMA20).toLocaleString()})`);
  }

  // Near Buy = 2 of 3 BUY rules met; Near Sell = 2 of 3 SELL rules met
  const isAlmostBuy = !isMasterEntryTriggered && buyRulesPassedCount === 2;
  const almostBuyMissingCount = 3 - buyRulesPassedCount;
  const isAlmostExit = !isMasterExitTriggered && sellRulesPassedCount === 2;

  // Trend stage & action advice
  const isInCloudConsolidation = !tkAboveMidBB && !tkBelowMidBB && closedClose >= lowerBB && closedClose <= upperBB;
  const hasReversalCross = buyOutlierRedVolSL;
  const reversalCrossBarClose = buyOutlierSLPrice || closedCandle.low;
  const isExitTriggered = isMasterExitTriggered || buyOutlierRedVolSL;
  const exitTriggerPrice = buyOutlierSLPrice || lowerBB;

  let trendStage: ConfluenceEvaluationResult['trendStage'] = 'NEUTRAL';
  let trendActionAdvice = '';
  if (isMasterEntryTriggered) {
    trendStage = 'TREND_INCEPTION';
    trendActionAdvice = `BUY (${tfLabel}): Bar touched Upper BB ($${upperBB.toFixed(2)}), T/K > Mid BB ($${midBB.toFixed(2)}), Green Vol > MA20 (${volMetrics.volumeRatio.toFixed(2)}x). SL on Red Outlier Vol > ${Math.round(Math.max(volMetrics.maxPrevGreenVol, volMetrics.volMA20)).toLocaleString()}.`;
  } else if (isMasterExitTriggered) {
    trendStage = 'TREND_BROKEN';
    trendActionAdvice = `SELL (${tfLabel}): Bar touched Lower BB ($${lowerBB.toFixed(2)}), T/K < Mid BB ($${midBB.toFixed(2)}), Vol > MA20 (${volMetrics.volumeRatio.toFixed(2)}x). SL on Green Outlier Vol > ${Math.round(Math.max(volMetrics.maxPrevRedVol, volMetrics.volMA20)).toLocaleString()}.`;
  } else if (buyOutlierRedVolSL) {
    trendStage = 'TREND_BROKEN';
    trendActionAdvice = `BUY SL HIT (${tfLabel}): Red Volume Outlier (${Math.round(barVolume).toLocaleString()}) > MA20 (${Math.round(volMetrics.volMA20).toLocaleString()}) & > prev Green Vols (${Math.round(volMetrics.maxPrevGreenVol).toLocaleString()}).`;
  } else if (sellOutlierGreenVolSL) {
    trendStage = 'APPROACHING_BUY';
    trendActionAdvice = `SELL SL HIT (${tfLabel}): Green Volume Outlier (${Math.round(barVolume).toLocaleString()}) > MA20 (${Math.round(volMetrics.volMA20).toLocaleString()}) & > prev Red Vols (${Math.round(volMetrics.maxPrevRedVol).toLocaleString()}).`;
  } else if (isAlmostBuy) {
    trendStage = 'APPROACHING_BUY';
    trendActionAdvice = `Near Buy (${buyRulesPassedCount}/3 on ${tfLabel}): Missing ${missingBuyConditions[0]}.`;
  } else if (isAlmostExit) {
    trendStage = 'APPROACHING_SELL';
    trendActionAdvice = `Near Sell (${sellRulesPassedCount}/3 on ${tfLabel}): Missing ${missingSellConditions[0]}.`;
  } else if (isInCloudConsolidation) {
    trendStage = 'CONSOLIDATION';
    trendActionAdvice = `${tfLabel} ranging inside Bollinger Bands ($${lowerBB.toFixed(2)}–$${upperBB.toFixed(2)}) with mixed Ichimoku T/K around Mid BB ($${midBB.toFixed(2)}).`;
  } else {
    trendStage = 'NEUTRAL';
    trendActionAdvice = `Scanning ${tfLabel} for Upper/Lower BB touch + Ichimoku T/K vs Mid BB + Vol > MA(20).`;
  }

  const trendStrengthScore = Math.round((Math.max(buyRulesPassedCount, sellRulesPassedCount) / 3) * 100);
  const entrySummary = isMasterEntryTriggered
    ? `BUY 3/3 (${tfLabel}): Upper BB Touch + T/K > Mid BB + Green Vol > MA20`
    : isMasterExitTriggered
    ? `SELL 3/3 (${tfLabel}): Lower BB Touch + T/K < Mid BB + Vol > MA20`
    : `BUY ${buyRulesPassedCount}/3 | SELL ${sellRulesPassedCount}/3 (${tfLabel})`;
  const exitSummary = buyOutlierRedVolSL
    ? `BUY SL: Red Vol Outlier (${Math.round(barVolume).toLocaleString()} > Green max ${Math.round(volMetrics.maxPrevGreenVol).toLocaleString()})`
    : sellOutlierGreenVolSL
    ? `SELL SL: Green Vol Outlier (${Math.round(barVolume).toLocaleString()} > Red max ${Math.round(volMetrics.maxPrevRedVol).toLocaleString()})`
    : `No Volume Outlier SL`;

  const tkStopFallback = buyOutlierSLPrice > 0 ? buyOutlierSLPrice : (kijun < closedClose ? kijun : barLow);

  return {
    ticker,
    strategyTimeframe: tfLabel,
    isMasterEntryTriggered,
    isMasterExitTriggered,
    isFreshTrendInception: isMasterEntryTriggered,
    isActivelyRidingTrend: tkAboveMidBB && closedClose > midBB,
    upperBB,
    midBB,
    lowerBB,
    barHigh,
    barLow,
    barOpen,
    barVolume,
    volMA20: volMetrics.volMA20,
    volumeRatio: volMetrics.volumeRatio,
    isGreenCandle: volMetrics.isGreen,
    touchedUpperBB,
    tkAboveMidBB,
    volGreenAboveMA,
    buyRulesPassedCount,
    touchedLowerBB,
    tkBelowMidBB,
    volAboveMA,
    sellRulesPassedCount,
    maxPrevGreenVol: volMetrics.maxPrevGreenVol,
    maxPrevRedVol: volMetrics.maxPrevRedVol,
    buyOutlierRedVolSL,
    sellOutlierGreenVolSL,
    buyOutlierSLPrice,
    sellOutlierSLPrice,
    lastBuyOutlierTime,
    lastSellOutlierTime,
    entryDailyTkCross: tkAboveMidBB,
    entry1hTkBullish: tenkan >= kijun,
    entry1hPriceAboveCloud: closedClose > cloudTop,
    entry1hTkAboveCloud: tkAboveMidBB,
    entry1hChikouBullish: closedClose > close26Ago,
    entry1hFutureCloudBullish: futureSenkouA > futureSenkouB,
    entry1hKumoClearance: touchedUpperBB,
    entry1hVolumeConfirmed: volGreenAboveMA,
    candleRvol: volMetrics.volumeRatio,
    totalPillarsPassed: buyRulesPassedCount,
    hasReversalCross,
    reversalCrossBarClose,
    exitTriggerPrice,
    isExitTriggered,
    exitConfirmationStatus: buyOutlierRedVolSL
      ? 'BUY_SL_RED_VOL_OUTLIER'
      : sellOutlierGreenVolSL
      ? 'SELL_SL_GREEN_VOL_OUTLIER'
      : isMasterExitTriggered
      ? 'SELL_ENTRY_TRIGGERED'
      : 'NO_OUTLIER_SL',
    isAlmostBuy,
    almostBuyMissingCount,
    almostBuyMissingConditions: missingBuyConditions,
    isAlmostExit,
    almostExitMissingConditions: missingSellConditions,
    trendStage,
    trendStrengthScore,
    barsInTrend: isMasterEntryTriggered ? 1 : 0,
    trendActionAdvice,
    closedCandleIndex: closedIndex,
    closedCandleTime: closedCandle.time,
    closedCandleClose: closedClose,
    liveCandleTime: liveCandle.time,
    liveCandlePrice: livePrice,
    entryTkBullishCross: tenkan >= kijun,
    entryTenkanAboveCloud: tenkan > midBB,
    entryKijunAboveCloud: kijun > midBB,
    entryChikouBullish: closedClose > close26Ago,
    entryFutureCloudBullish: futureSenkouA > futureSenkouB,
    entryStochBullish: volGreenAboveMA,
    entryCciBullish: touchedUpperBB,
    entryNoChopAboveCloud: tkAboveMidBB,
    entryPassedCount: buyRulesPassedCount,
    exitTkBearishCross: tenkan < kijun,
    exitTenkanBelowCloud: tenkan < midBB,
    exitKijunBelowCloud: kijun < midBB,
    exitChikouBearish: closedClose < close26Ago,
    exitStochBearish: volAboveMA,
    exitCciBearish: touchedLowerBB,
    exitNoChopBelowCloud: tkBelowMidBB,
    exitPassedCount: sellRulesPassedCount,
    trendMet: tkAboveMidBB,
    stochMet: volGreenAboveMA,
    cciMet: touchedUpperBB,
    conditionsPassedCount: buyRulesPassedCount,
    currentPrice: livePrice,
    tenkan,
    kijun,
    cloudTop,
    cloudBottom,
    senkouA,
    senkouB,
    futureSenkouA,
    futureSenkouB,
    close26Ago,
    stochK: closedCandle.stochK ?? 50,
    stochD: closedCandle.stochD ?? 50,
    cci: closedCandle.cci20 ?? closedCandle.cci40 ?? 0,
    tkCrossoverStopLoss: tkStopFallback,
    isInCloudConsolidation,
    trendSummary: `${tfLabel} T/K: T:$${tenkan.toFixed(2)} K:$${kijun.toFixed(2)} vs Mid BB:$${midBB.toFixed(2)}`,
    chikouSummary: `BB(20,2): L:$${lowerBB.toFixed(2)} | M:$${midBB.toFixed(2)} | U:$${upperBB.toFixed(2)}`,
    futureCloudSummary: `Vol: ${Math.round(barVolume).toLocaleString()} vs MA20: ${Math.round(volMetrics.volMA20).toLocaleString()} (${volMetrics.volumeRatio.toFixed(2)}x)`,
    stochSummary: `Prev Max Green Vol: ${Math.round(volMetrics.maxPrevGreenVol).toLocaleString()}`,
    cciSummary: `Prev Max Red Vol: ${Math.round(volMetrics.maxPrevRedVol).toLocaleString()}`,
    entrySummary,
    exitSummary,
    confluenceReason: `${entrySummary} | ${exitSummary}`,
  };
}

/**
 * Evaluates ticker quotes and candles against the active Ichimoku + BB + Vol MA(20) strategy
 */
export function evaluateTickerSignals(
  quote: TickerQuote,
  rawCandles: Candle[],
  rules: SignalRuleConfig[]
): SignalAlert[] {
  const alerts: SignalAlert[] = [];
  if (!rawCandles || rawCandles.length < 22) return alerts;

  const isGold = isGoldTicker(quote.symbol);
  const activeRule =
    rules.find(r => r.enabled && (isGold ? r.id.includes('xauusd') : r.id.includes('stocks'))) ||
    rules.find(r => r.enabled && r.category === 'ichimoku_confluence') ||
    rules[0];
  if (!activeRule) return alerts;

  const result = evaluateConfluenceDetails(quote.symbol, rawCandles, activeRule.params);
  const tf = result.strategyTimeframe;
  const candleKey = result.closedCandleTime || 'latest';

  // 1. BUY Signal (3/3)
  if (result.isMasterEntryTriggered) {
    alerts.push({
      id: `alert-${quote.symbol}-buy-${candleKey}`,
      timestamp: new Date().toISOString(),
      ticker: quote.symbol,
      ruleId: activeRule.id,
      ruleName: `${tf} BUY: BB Upper + T/K > Mid BB + Green Vol > MA20`,
      pipeline: `Ichimoku + BB + Vol (${tf})`,
      signal: 'BUY',
      direction: 'BULLISH',
      triggerPrice: result.currentPrice || quote.price,
      rvol: result.volumeRatio,
      volume: result.barVolume,
      reason: result.trendActionAdvice,
      dismissed: false,
      confluenceStatus: {
        trendMet: result.tkAboveMidBB,
        stochMet: result.volGreenAboveMA,
        cciMet: result.touchedUpperBB,
        tenkan: result.tenkan,
        kijun: result.kijun,
        cloudTop: result.upperBB,
        cloudBottom: result.lowerBB,
        stochK: result.volumeRatio,
        cci: result.midBB,
      },
    });
  }

  // 2. SELL Signal (3/3)
  if (result.isMasterExitTriggered) {
    alerts.push({
      id: `alert-${quote.symbol}-sell-${candleKey}`,
      timestamp: new Date().toISOString(),
      ticker: quote.symbol,
      ruleId: activeRule.id,
      ruleName: `${tf} SELL: BB Lower + T/K < Mid BB + Vol > MA20`,
      pipeline: `Ichimoku + BB + Vol (${tf})`,
      signal: 'SELL',
      direction: 'BEARISH',
      triggerPrice: result.currentPrice || quote.price,
      rvol: result.volumeRatio,
      volume: result.barVolume,
      reason: result.trendActionAdvice,
      dismissed: false,
      confluenceStatus: {
        trendMet: result.tkBelowMidBB,
        stochMet: result.volAboveMA,
        cciMet: result.touchedLowerBB,
        tenkan: result.tenkan,
        kijun: result.kijun,
        cloudTop: result.upperBB,
        cloudBottom: result.lowerBB,
        stochK: result.volumeRatio,
        cci: result.midBB,
      },
    });
  }

  // 3. BUY SL: Red Outlier Volume Alert
  if (result.buyOutlierRedVolSL) {
    alerts.push({
      id: `alert-${quote.symbol}-sl-red-vol-${candleKey}`,
      timestamp: new Date().toISOString(),
      ticker: quote.symbol,
      ruleId: 'rule-outlier-red-vol-sl',
      ruleName: `${tf} BUY SL: Red Vol Outlier (> Green Vols & MA20)`,
      pipeline: 'Volume Outlier SL',
      signal: 'WARN',
      direction: 'BEARISH',
      triggerPrice: result.currentPrice || quote.price,
      rvol: result.volumeRatio,
      volume: result.barVolume,
      reason: result.exitSummary,
      dismissed: false,
    });
  }

  // 4. SELL SL: Green Outlier Volume Alert
  if (result.sellOutlierGreenVolSL) {
    alerts.push({
      id: `alert-${quote.symbol}-sl-green-vol-${candleKey}`,
      timestamp: new Date().toISOString(),
      ticker: quote.symbol,
      ruleId: 'rule-outlier-green-vol-sl',
      ruleName: `${tf} SELL SL: Green Vol Outlier (> Red Vols & MA20)`,
      pipeline: 'Volume Outlier SL',
      signal: 'WARN',
      direction: 'BULLISH',
      triggerPrice: result.currentPrice || quote.price,
      rvol: result.volumeRatio,
      volume: result.barVolume,
      reason: result.exitSummary,
      dismissed: false,
    });
  }

  // 5. Near Buy (2/3)
  if (result.isAlmostBuy) {
    alerts.push({
      id: `alert-${quote.symbol}-near-buy-${candleKey}`,
      timestamp: new Date().toISOString(),
      ticker: quote.symbol,
      ruleId: 'rule-bb-ichimoku-near-buy',
      ruleName: `${tf} Near Buy (2/3 Met)`,
      pipeline: 'Approaching Buy Setup',
      signal: 'WARN',
      direction: 'BULLISH',
      triggerPrice: result.currentPrice || quote.price,
      rvol: result.volumeRatio,
      volume: result.barVolume,
      reason: `Missing: ${result.almostBuyMissingConditions.join(', ')}`,
      dismissed: false,
    });
  }

  return alerts;
}

/**
 * Checks all universe quotes using the exact strategy timeframe:
 * - XAUUSD / GOLD: 15-MIN ('15')
 * - Stocks: 1-HR ('60')
 */
export function evaluateSignals(
  quotes: TickerQuote[],
  rules: SignalRuleConfig[],
  maxAlerts: number = 20
): SignalAlert[] {
  const alerts: SignalAlert[] = [];

  for (const quote of quotes) {
    if (alerts.length >= maxAlerts) break;
    const res = getStrategyResolution(quote.symbol);
    const candles =
      marketDataService.getCachedCandles(quote.symbol, res) ||
      marketDataService.getCachedCandles(quote.symbol, '60') ||
      marketDataService.getCachedCandles(quote.symbol) ||
      [];
    const tickerAlerts = evaluateTickerSignals(quote, candles, rules);

    for (const a of tickerAlerts) {
      if (alerts.length < maxAlerts) {
        alerts.push(a);
      }
    }
  }

  return alerts;
}

export function getAccuracyStats(): SignalAccuracyStats[] {
  return [
    {
      ruleId: 'rule-ichimoku-bb-vol-stocks',
      ruleName: 'Ichimoku + BB (20,2) + Vol MA(20) BUY (15M Gold / 1-HR Stocks)',
      totalTriggers: 0,
      evaluatedTriggers: 0,
      winCount1D: 0,
      winCount3D: 0,
      winCount5D: 0,
      winRate1D: 0,
      winRate3D: 0,
      winRate5D: 0,
      avgReturnPct1D: 0,
      avgReturnPct3D: 0,
      avgReturnPct5D: 0,
    },
    {
      ruleId: 'rule-ichimoku-bb-vol-xauusd',
      ruleName: 'Ichimoku + BB (20,2) + Vol MA(20) SELL (15M Gold / 1-HR Stocks)',
      totalTriggers: 0,
      evaluatedTriggers: 0,
      winCount1D: 0,
      winCount3D: 0,
      winCount5D: 0,
      winRate1D: 0,
      winRate3D: 0,
      winRate5D: 0,
      avgReturnPct1D: 0,
      avgReturnPct3D: 0,
      avgReturnPct5D: 0,
    },
  ];
}

export function calculateSignalAccuracy(
  _alerts: SignalAlert[],
  _rules: SignalRuleConfig[]
): SignalAccuracyStats[] {
  return getAccuracyStats();
}
