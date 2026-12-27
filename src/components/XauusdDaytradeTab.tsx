import React, { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import { 
  Activity, 
  AlertCircle, 
  ArrowDownRight, 
  ArrowUpRight, 
  BarChart3,
  Bell, 
  BookOpen,
  Calendar,
  Check, 
  CheckCircle2, 
  ChevronDown,
  Clock, 
  Cloud, 
  Crosshair, 
  Columns,
  ExternalLink, 
  Eye, 
  Filter,
  Flame, 
  HelpCircle, 
  Layers, 
  Maximize2, 
  Minimize2,
  Pencil,
  Play, 
  Plus, 
  Radio,
  RefreshCw, 
  Rows,
  ShieldAlert, 
  ShieldCheck, 
  Sliders,
  Sparkles, 
  Square,
  Target, 
  TrendingDown, 
  TrendingUp, 
  Trophy,
  Volume2, 
  VolumeX, 
  X,
  XCircle,
  Zap 
} from 'lucide-react';
import { Candle, SignalAccuracyStats, SignalAlert, TickerQuote, PaperAccount, Position } from '../types/trading';
import { marketDataService } from '../services/marketDataService';
import { evaluateConfluenceDetails, ConfluenceEvaluationResult } from '../services/signalEngine';
import { PositionForecastDrawer } from './PositionForecastDrawer';
import { 
  evaluateMultiTimeframeConfluence, 
  runAllStrategiesBacktest, 
  StrategyPerformanceStats, 
  MultiTimeframeConfluenceState,
  FastTkSignalState,
  evaluateFastTkSignal,
  MarketRegimeType,
  BacktestTradeRecord
} from '../services/xauusdBacktestEngine';
import { DEFAULT_STRATEGY_STUDIES, TradingViewWidget } from './TradingViewWidget';
import { StrategyChartWidget } from './StrategyChartWidget';
import { usePersistedState } from '../utils/usePersistedState';
import { formatCurrency, formatPercent } from '../utils/formatters';
import { 
  playSignalChime, 
  sendSystemNotification, 
  unlockAudio, 
  isAudioUnlocked,
  requestBrowserNotificationPermission,
  getNotificationPermission,
  createBackgroundWorkerTimer
} from '../utils/browserNotifications';

interface XauusdDaytradeTabProps {
  onOpenNewPositionWithTicker: (symbol: string, currentPrice: number) => void;
  xauusdSignals?: any[];
  onExecutePaperOrder?: (
    ticker: string,
    type: 'LONG' | 'SHORT',
    shares: number,
    price: number,
    stopPct?: number,
    targetPct?: number
  ) => void;
  onNavigateToTab?: (tab: string) => void;
  paperAccount?: PaperAccount;
  openPositions?: Position[];
}

export const XauusdDaytradeTab: React.FC<XauusdDaytradeTabProps> = ({
  onOpenNewPositionWithTicker,
  xauusdSignals = [],
  onExecutePaperOrder,
  onNavigateToTab,
  paperAccount,
  openPositions,
}) => {
  // Main view mode: 'live' (Live Dual Confluence + TV Chart) | 'backtest' (Strategy Optimizer & Accuracy Stats) | 'split' (Chart + Stats)
  const [viewMode, setViewMode] = useState<'live' | 'backtest' | 'split'>('live');

  // Mobile timeframe tab toggle: 'ALL' (Both 5M & 15M) | '5M' | '15M'
  const [mobilePillarView, setMobilePillarView] = useState<'ALL' | '5M' | '15M'>('ALL');

  // Timeframe selection for chart: '1', '5', '15', '30' (default: 15M per active strategy)
  const [selectedTimeframe, setSelectedTimeframe] = useState<'1' | '5' | '15' | '30'>('15');
  const [chartInterval, setChartInterval] = useState<string>('15');
  const [isChartFullscreen, setIsChartFullscreen] = useState<boolean>(false);

  // Multi-chart split layout options: single (15M default), 2-split vertical, 2-split horizontal
  const [chartLayout, setChartLayout] = useState<'single' | 'split-vertical' | 'split-horizontal'>('single');
  const [trendTimeframe, setTrendTimeframe] = useState<'30M' | '15M' | '1D'>('15M');
  const [entryTimeframe, setEntryTimeframe] = useState<'1M' | '5M' | '15M' | '1HR'>('15M');
  const [chartIntervalTop, setChartIntervalTop] = useState<string>('60');
  const [chartIntervalBottom, setChartIntervalBottom] = useState<string>('15');
  const [showDrawingTools, setShowDrawingTools] = useState<boolean>(true);
  const [chartEngine, setChartEngine] = usePersistedState<'native' | 'tradingview'>('xauusd_chart_engine_v1', 'native');
  const [showForecastTool, setShowForecastTool] = useState<boolean>(false);

  // Selected trade state (from historical backtest or running paper positions)
  const [selectedTrade, setSelectedTrade] = useState<{
    id: string;
    direction: 'LONG' | 'SHORT' | 'BUY' | 'SELL';
    entryPrice: number;
    stopLossPrice?: number;
    targetPrice?: number;
    quantity?: number;
    amount?: number;
    isRunning?: boolean;
    exitPrice?: number;
    pnlDollar?: number;
    pnlPct?: number;
    isWin?: boolean;
    exitTime?: string;
    entryTime?: string;
  } | null>(null);

  const [customEntryPrice, setCustomEntryPrice] = useState<number | null>(null);
  const [customStopLossPrice, setCustomStopLossPrice] = useState<number | null>(null);
  const [customTargetPrice, setCustomTargetPrice] = useState<number | null>(null);
  const [tradeAmount, setTradeAmount] = useState<number>(10);
  
  // Market data state
  const [goldQuote, setGoldQuote] = useState<TickerQuote | null>(null);
  const [candles1m, setCandles1m] = useState<Candle[]>([]);
  const [candles5m, setCandles5m] = useState<Candle[]>([]);
  const [candles15m, setCandles15m] = useState<Candle[]>([]);
  const [candles30m, setCandles30m] = useState<Candle[]>([]);
  const [candles1h, setCandles1h] = useState<Candle[]>([]);
  const [candles1d, setCandles1d] = useState<Candle[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [lastUpdated, setLastUpdated] = useState<Date>(new Date());
  
  // Audio chime & background notification states
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission | 'unsupported'>('default');
  const [showNotificationModal, setShowNotificationModal] = useState<boolean>(false);
  const [quickOrderNotice, setQuickOrderNotice] = useState<string | null>(null);

  // User Signal Checker Display Filter: 'AUTO' | 'BUY' | 'SELL' | 'CONSOLIDATION'
  const [signalFilterMode, setSignalFilterMode] = useState<'AUTO' | 'BUY' | 'SELL' | 'CONSOLIDATION'>('AUTO');
  const lastFiredAlertSignatureRef = useRef<string>('');
  const isInitialMountRef = useRef<boolean>(true);
  const [inTabSignalToast, setInTabSignalToast] = useState<{
    title: string;
    body: string;
    direction: 'BULLISH' | 'BEARISH';
    timestamp: number;
  } | null>(null);

  // Active Signal Strategy Model: 'DUAL_MASTER' (30M TK Cross + 1M Ichimoku) or 'FAST_TK' (1M Fast TK Cross)
  const [activeSignalStrategy, setActiveSignalStrategy] = useState<'DUAL_MASTER' | 'FAST_TK'>('DUAL_MASTER');

  // Strategy Optimizer & Backtest state (default: Ichimoku + BB (20,2) + Vol MA(20) Outlier SL)
  const [selectedStrategyId, setSelectedStrategyId] = useState<string>('strat-ichimoku-bb-vol-outlier');
  const [tradeFilter, setTradeFilter] = useState<'ALL' | 'WINS' | 'LOSSES'>('ALL');
  const [isBacktesting, setIsBacktesting] = useState<boolean>(false);
  const [sortBy, setSortBy] = useState<'SCORE' | 'WINRATE' | 'PROFIT_FACTOR' | 'NET_PROFIT'>('SCORE');

  // Check notification permission on mount
  useEffect(() => {
    setNotificationPermission(getNotificationPermission());
  }, []);

  // Sync chart interval when timeframe button is clicked
  const handleSelectTimeframe = (tf: '1' | '5' | '15' | '30') => {
    setSelectedTimeframe(tf);
    setChartInterval(tf);
  };

  // Fetch Gold quotes and candles across timeframes (1m 1-month, 5m, 15m, 30m 1-month, 1h, and 1D)
  const fetchGoldData = useCallback(async (isSilent = false) => {
    if (!isSilent) setIsLoading(true);
    setIsRefreshing(true);

    try {
      // 1. Fetch live quote for XAUUSD
      const quote = await marketDataService.getQuote('XAUUSD');
      setGoldQuote(quote);

      // 2. Parallel fetch candles across timeframes: 1-Month of 1M bars (32,000 candles), 1-Month of 30M bars, etc.
      const [c1, c5, c15, c30, c1h, c1d] = await Promise.all([
        marketDataService.getCandles('XAUUSD', '1M', '1', !isSilent),
        marketDataService.getCandles('XAUUSD', '1M', '5', !isSilent),
        marketDataService.getCandles('XAUUSD', '1M', '15', !isSilent),
        marketDataService.getCandles('XAUUSD', '1M', '30', !isSilent),
        marketDataService.getCandles('XAUUSD', '3M', '60', !isSilent),
        marketDataService.getCandles('XAUUSD', '1Y', 'D', !isSilent),
      ]);

      setCandles1m(c1);
      setCandles5m(c5);
      setCandles15m(c15);
      setCandles30m(c30);
      setCandles1h(c1h);
      setCandles1d(c1d);
      setLastUpdated(new Date());
    } catch (err) {
      console.error('Error fetching XAUUSD daytrade data:', err);
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  // Use unthrottled Web Worker heartbeat timer for background updates
  useEffect(() => {
    fetchGoldData();
    // createBackgroundWorkerTimer is NOT throttled to 1 minute by browsers when the tab is in the background!
    const cleanupWorkerTimer = createBackgroundWorkerTimer(() => {
      fetchGoldData(true);
    }, 10000); // 10-second polling for active daytrading

    return () => {
      cleanupWorkerTimer();
    };
  }, [fetchGoldData]);

  // 1. Evaluate Individual Timeframe Confluences
  const confluence5m: ConfluenceEvaluationResult = useMemo(() => {
    if (!candles5m || candles5m.length === 0) {
      return evaluateConfluenceDetails('XAUUSD', []);
    }
    return evaluateConfluenceDetails('XAUUSD', candles5m);
  }, [candles5m]);

  const confluence15m: ConfluenceEvaluationResult = useMemo(() => {
    if (!candles15m || candles15m.length === 0) {
      return evaluateConfluenceDetails('XAUUSD', []);
    }
    return evaluateConfluenceDetails('XAUUSD', candles15m);
  }, [candles15m]);

  // Trend candles based on selected trend timeframe (30M or 15M or 1D) for chart displays
  const trendCandles = useMemo(() => {
    if (trendTimeframe === '30M') {
      return candles30m && candles30m.length > 0 ? candles30m : candles15m;
    }
    if (trendTimeframe === '15M') {
      return candles15m && candles15m.length > 0 ? candles15m : candles30m;
    }
    return candles1d && candles1d.length > 0 ? candles1d : candles30m;
  }, [trendTimeframe, candles30m, candles15m, candles1d]);

  // 2. Evaluate Multi-Timeframe Combined Confluence (defaults to 15M entry)
  const mtfConfluence: MultiTimeframeConfluenceState = useMemo(() => {
    const entryCandles = entryTimeframe === '15M' && candles15m.length > 0
      ? candles15m
      : entryTimeframe === '1M' && candles1m.length > 0
      ? candles1m
      : entryTimeframe === '5M' && candles5m.length > 0
      ? candles5m
      : (candles1h && candles1h.length > 0 ? candles1h : candles30m);
    const macroCandles = trendTimeframe === '15M' && candles15m.length > 0
      ? candles15m
      : trendTimeframe === '30M' && candles30m.length > 0
      ? candles30m
      : (candles1d && candles1d.length > 0 ? candles1d : candles30m);
    return evaluateMultiTimeframeConfluence(entryCandles, macroCandles, entryTimeframe, trendTimeframe);
  }, [candles1m, candles5m, candles1h, candles30m, candles15m, candles1d, entryTimeframe, trendTimeframe]);

  // 2b. Evaluate Fast Tenkan-Kijun Cross strategy
  const fastTkSignal: FastTkSignalState = useMemo(() => {
    const entryCandles = entryTimeframe === '15M' && candles15m.length > 0
      ? candles15m
      : entryTimeframe === '1M' && candles1m.length > 0
      ? candles1m
      : entryTimeframe === '5M' && candles5m.length > 0
      ? candles5m
      : candles1h;
    return evaluateFastTkSignal(entryCandles);
  }, [candles1m, candles5m, candles15m, candles1h, entryTimeframe]);

  // 3. Run Strategy Optimizer & Accuracy Stats Backtest (defaults to 15M Ichimoku + BB (20,2) + Vol MA(20))
  const backtestResults = useMemo(() => {
    const entryCandles = entryTimeframe === '15M' && candles15m.length > 0
      ? candles15m
      : entryTimeframe === '1M' && candles1m.length > 0
      ? candles1m
      : entryTimeframe === '5M' && candles5m.length > 0
      ? candles5m
      : (candles1h && candles1h.length > 0 ? candles1h : candles30m);
    const macroCandles = trendTimeframe === '15M' && candles15m.length > 0
      ? candles15m
      : trendTimeframe === '30M' && candles30m.length > 0
      ? candles30m
      : (candles1d && candles1d.length > 0 ? candles1d : candles30m);
    return runAllStrategiesBacktest(entryCandles, macroCandles, 10000, trendTimeframe, entryTimeframe);
  }, [candles1m, candles5m, candles1h, candles30m, candles15m, candles1d, trendTimeframe, entryTimeframe]);

  // Sorted strategy list based on user filter
  const sortedStrategies = useMemo(() => {
    const list = [...backtestResults.rankedStrategies];
    if (sortBy === 'WINRATE') {
      list.sort((a, b) => b.winRatePct - a.winRatePct);
    } else if (sortBy === 'PROFIT_FACTOR') {
      list.sort((a, b) => b.profitFactor - a.profitFactor);
    } else if (sortBy === 'NET_PROFIT') {
      list.sort((a, b) => b.netProfitDollar - a.netProfitDollar);
    } else {
      list.sort((a, b) => b.compositeScore - a.compositeScore);
    }
    return list;
  }, [backtestResults, sortBy]);

  // Selected Strategy for Deep Dive
  const currentSelectedStrategy: StrategyPerformanceStats = useMemo(() => {
    return (
      backtestResults.rankedStrategies.find(s => s.id === selectedStrategyId) ||
      backtestResults.topStrategy
    );
  }, [backtestResults, selectedStrategyId]);

  // Filtered trades for the selected strategy
  const filteredTrades = useMemo(() => {
    if (!currentSelectedStrategy) return [];
    if (tradeFilter === 'WINS') {
      return currentSelectedStrategy.trades.filter(t => t.isWin);
    }
    if (tradeFilter === 'LOSSES') {
      return currentSelectedStrategy.trades.filter(t => !t.isWin);
    }
    return currentSelectedStrategy.trades;
  }, [currentSelectedStrategy, tradeFilter]);

  // Active confluence based on selected single timeframe (for quick reference)
  const activeConfluence = selectedTimeframe === '5' ? confluence5m : confluence15m;

  // Effective regime for display and alert (respects user dropdown selection)
  const effectiveRegime: MarketRegimeType = 
    signalFilterMode === 'AUTO' ? mtfConfluence.marketRegime : signalFilterMode;

  // Auto-dismiss in-tab signal toast after 8 seconds
  useEffect(() => {
    if (!inTabSignalToast) return;
    const timer = setTimeout(() => {
      setInTabSignalToast(null);
    }, 8000);
    return () => clearTimeout(timer);
  }, [inTabSignalToast]);

  // Sound chime & background notification trigger on 15M Ichimoku + BB (20,2) + Vol MA(20) signals
  useEffect(() => {
    if (!soundEnabled) return;
    if (candles15m.length === 0 || isLoading) return;

    let alertSignature = '';
    let shouldChime: 'BULLISH' | 'BEARISH' | 'WARNING' | null = null;
    let notifTitle = '';
    let notifBody = '';
    let notifDir: 'BULLISH' | 'BEARISH' = 'BULLISH';

    const barKey = confluence15m.closedCandleTime || String(confluence15m.closedCandleIndex);
    if (confluence15m.isMasterEntryTriggered) {
      alertSignature = `XAU15_BUY_${barKey}`;
      shouldChime = 'BULLISH';
      notifDir = 'BULLISH';
      notifTitle = 'XAUUSD 15M BUY (3/3 Rules Met)';
      notifBody = `Touched Upper BB ($${confluence15m.upperBB.toFixed(2)}), T/K above Mid BB ($${confluence15m.midBB.toFixed(2)}), Green Vol ${confluence15m.volumeRatio.toFixed(2)}x MA(20).`;
    } else if (confluence15m.isMasterExitTriggered) {
      alertSignature = `XAU15_SELL_${barKey}`;
      shouldChime = 'BEARISH';
      notifDir = 'BEARISH';
      notifTitle = 'XAUUSD 15M SELL (3/3 Rules Met)';
      notifBody = `Touched Lower BB ($${confluence15m.lowerBB.toFixed(2)}), T/K below Mid BB ($${confluence15m.midBB.toFixed(2)}), Vol ${confluence15m.volumeRatio.toFixed(2)}x MA(20).`;
    } else if (confluence15m.buyOutlierRedVolSL) {
      alertSignature = `XAU15_RED_SL_${barKey}`;
      shouldChime = 'BEARISH';
      notifDir = 'BEARISH';
      notifTitle = 'XAUUSD 15M BUY SL: Outlier Red Volume';
      notifBody = `Red candle volume (${confluence15m.volumeRatio.toFixed(2)}x MA20) exceeded previous Green volumes. SL ref: $${confluence15m.buyOutlierSLPrice.toFixed(2)}.`;
    } else if (confluence15m.sellOutlierGreenVolSL) {
      alertSignature = `XAU15_GREEN_SL_${barKey}`;
      shouldChime = 'BULLISH';
      notifDir = 'BULLISH';
      notifTitle = 'XAUUSD 15M SELL SL: Outlier Green Volume';
      notifBody = `Green candle volume (${confluence15m.volumeRatio.toFixed(2)}x MA20) exceeded previous Red volumes. SL ref: $${confluence15m.sellOutlierSLPrice.toFixed(2)}.`;
    } else {
      alertSignature = `XAU15_WAIT_${barKey}`;
    }

    if (signalFilterMode === 'BUY' && notifDir === 'BEARISH') {
      shouldChime = null;
      notifTitle = '';
    } else if (signalFilterMode === 'SELL' && notifDir === 'BULLISH') {
      shouldChime = null;
      notifTitle = '';
    } else if (signalFilterMode === 'CONSOLIDATION') {
      shouldChime = null;
      notifTitle = '';
    }

    if (isInitialMountRef.current) {
      isInitialMountRef.current = false;
      lastFiredAlertSignatureRef.current = alertSignature;
      return;
    }

    if (alertSignature && alertSignature !== lastFiredAlertSignatureRef.current) {
      lastFiredAlertSignatureRef.current = alertSignature;
      if (shouldChime && notifTitle) {
        playSignalChime(shouldChime);
        setInTabSignalToast({
          title: notifTitle,
          body: notifBody,
          direction: notifDir,
          timestamp: Date.now(),
        });
        sendSystemNotification(notifTitle, {
          body: notifBody,
          direction: notifDir,
          playSound: false,
        });
      }
    }
  }, [
    soundEnabled,
    signalFilterMode,
    isLoading,
    candles15m.length,
    confluence15m.closedCandleTime,
    confluence15m.closedCandleIndex,
    confluence15m.isMasterEntryTriggered,
    confluence15m.isMasterExitTriggered,
    confluence15m.buyOutlierRedVolSL,
    confluence15m.sellOutlierGreenVolSL,
    confluence15m.upperBB,
    confluence15m.midBB,
    confluence15m.lowerBB,
    confluence15m.volumeRatio,
    confluence15m.buyOutlierSLPrice,
    confluence15m.sellOutlierSLPrice,
  ]);

  // Current Price & 24h stats
  const currentSpotPrice = goldQuote?.price || mtfConfluence.price || 2515.40;
  const dayChange = goldQuote?.change ?? 0;
  const dayChangePct = goldQuote?.changePercent ?? 0;

  // Dynamic Stop Loss based on Kijun-sen or Cloud bottom (Long)
  const dynamicStopLoss = useMemo(() => {
    const kijunVal = activeConfluence.kijun;
    const cloudBotVal = activeConfluence.cloudBottom;
    if (kijunVal > 0 && cloudBotVal > 0) {
      return Number(Math.min(kijunVal, cloudBotVal).toFixed(2));
    }
    return Number((currentSpotPrice * 0.995).toFixed(2));
  }, [activeConfluence, currentSpotPrice]);

  // Dynamic Stop Loss based on Kijun-sen or Cloud top (Short)
  const dynamicShortStopLoss = useMemo(() => {
    const kijunVal = activeConfluence.kijun;
    const cloudTopVal = activeConfluence.cloudTop;
    if (kijunVal > 0 && cloudTopVal > 0) {
      return Number(Math.max(kijunVal, cloudTopVal).toFixed(2));
    }
    return Number((currentSpotPrice * 1.005).toFixed(2));
  }, [activeConfluence, currentSpotPrice]);

  const riskPerOunce = Math.max(2.0, currentSpotPrice - dynamicStopLoss);
  const target1Price = Number((currentSpotPrice + riskPerOunce * 1.5).toFixed(2));
  const target2Price = Number((currentSpotPrice + riskPerOunce * 2.5).toFixed(2));

  const shortRiskPerOunce = Math.max(2.0, dynamicShortStopLoss - currentSpotPrice);
  const shortTarget1Price = Number((currentSpotPrice - shortRiskPerOunce * 1.5).toFixed(2));
  const shortTarget2Price = Number((currentSpotPrice - shortRiskPerOunce * 2.5).toFixed(2));

  // Active running paper trades on XAUUSD
  const runningPaperTrades = useMemo(() => {
    if (!paperAccount?.positions) return [];
    return paperAccount.positions.filter(p => p.ticker.toUpperCase() === 'XAUUSD');
  }, [paperAccount?.positions]);

  // Closed gold trade log — kept separate from the stock Trade Journal (Positions & Exits)
  // since XAUUSD trades reference a different timeframe pair (5M entry / 30M trend) than
  // stocks (1HR entry / 1D macro), and mixing them in one list obscures that distinction.
  const closedGoldTrades = useMemo(() => {
    if (!paperAccount?.history) return [];
    return paperAccount.history
      .filter(p => p.ticker.toUpperCase() === 'XAUUSD')
      .sort((a, b) => new Date(b.entryDate).getTime() - new Date(a.entryDate).getTime());
  }, [paperAccount?.history]);

  // Handle selecting/clicking a trade (from historical backtest or running paper positions)
  const handleSelectTrade = (trade: BacktestTradeRecord | Position | any) => {
    const isRunning = Boolean(
      trade.isRunning ||
      trade.status === 'RUNNING' ||
      trade.exitTime === 'RUNNING (LIVE)' ||
      trade.unrealizedPnlDollars !== undefined
    );
    
    const dir = trade.direction || (trade.type === 'SHORT' ? 'SHORT' : 'LONG');
    const isShort = dir === 'SHORT' || dir === 'SELL';
    const entry = Number(trade.entryPrice.toFixed(2));
    
    // Automatically update stop loss price
    const sl = trade.stopLossPrice != null && trade.stopLossPrice > 0
      ? Number(trade.stopLossPrice.toFixed(2))
      : Number((isShort ? entry + 8.0 : entry - 8.0).toFixed(2));
      
    // Target price
    const tp = trade.targetPrice != null && trade.targetPrice > 0
      ? Number(trade.targetPrice.toFixed(2))
      : Number((isShort ? entry - 16.0 : entry + 16.0).toFixed(2));

    // Reset amount to zero, except for running trades!
    const resolvedAmount = isRunning ? (trade.quantity ?? trade.amount ?? 10) : 0;

    setSelectedTrade({
      id: trade.id || `trade-${Date.now()}`,
      direction: dir,
      entryPrice: entry,
      stopLossPrice: sl,
      targetPrice: tp,
      quantity: resolvedAmount,
      amount: resolvedAmount,
      isRunning,
      exitPrice: trade.exitPrice,
      pnlDollar: trade.pnlDollar ?? trade.unrealizedPnlDollars,
      pnlPct: trade.pnlPct ?? trade.unrealizedPnlPercent,
      isWin: trade.isWin,
      exitTime: trade.exitTime,
      entryTime: trade.entryTime,
    });

    // Automatically update entry and stop loss price
    setCustomEntryPrice(entry);
    setCustomStopLossPrice(sl);
    setCustomTargetPrice(tp);
    setTradeAmount(resolvedAmount);

    // Reflect on chart: automatically open & sync forecast tool and chart HUD
    setShowForecastTool(true);
  };

  const handleClearSelectedTrade = () => {
    setSelectedTrade(null);
    setCustomEntryPrice(null);
    setCustomStopLossPrice(null);
    setCustomTargetPrice(null);
    setTradeAmount(10);
  };

  // Quick trade execution via Paper Trading
  const handleQuickTrade = (
    direction: 'LONG' | 'SHORT',
    overrideEntry?: number,
    overrideSl?: number,
    overrideAmount?: number
  ) => {
    const entry = overrideEntry ?? customEntryPrice ?? currentSpotPrice;
    const sl = overrideSl ?? (direction === 'LONG' ? (customStopLossPrice ?? dynamicStopLoss) : (customStopLossPrice ?? dynamicShortStopLoss));
    const risk = Math.max(1.0, Math.abs(entry - sl));
    const tp = direction === 'LONG' ? entry + risk * 2 : entry - risk * 2;
    const riskPct = Number(((risk / entry) * 100).toFixed(2));
    const targetPct = Number(((Math.abs(tp - entry) / entry) * 100).toFixed(2));
    const finalAmount = overrideAmount !== undefined && overrideAmount > 0 
      ? overrideAmount 
      : tradeAmount > 0 
      ? tradeAmount 
      : 10;

    const orderCost = finalAmount * entry;
    if (paperAccount && orderCost > paperAccount.balance) {
      setQuickOrderNotice(
        `Insufficient paper balance! This ${finalAmount}oz order requires ${formatCurrency(orderCost)} but available balance is ${formatCurrency(paperAccount.balance)}.`
      );
      setTimeout(() => setQuickOrderNotice(null), 6000);
      return;
    }
    
    if (onExecutePaperOrder) {
      onExecutePaperOrder('XAUUSD', direction, finalAmount, entry, riskPct, targetPct);
      setQuickOrderNotice(
        `Executed ${finalAmount} oz Gold ${direction} order at $${entry.toFixed(2)} with stop loss at $${sl.toFixed(2)}.`
      );
      setTimeout(() => setQuickOrderNotice(null), 6000);
    } else {
      onOpenNewPositionWithTicker('XAUUSD', entry);
    }
  };

  // Re-run backtest button handler
  const handleTriggerBacktest = () => {
    setIsBacktesting(true);
    setTimeout(() => {
      fetchGoldData(true);
      setIsBacktesting(false);
    }, 600);
  };

  // Request browser notification permissions
  const handleRequestNotifications = async () => {
    await unlockAudio();
    const perm = await requestBrowserNotificationPermission();
    setNotificationPermission(perm);
    if (perm === 'granted') {
      sendSystemNotification('XAUUSD Background Alerts Activated', {
        body: 'Audio chimes and system notifications will alert you even if this tab is running in the background or minimized.',
        direction: 'BULLISH',
        playSound: true,
      });
    }
  };

  // Test sound chime
  const handleTestAudio = async () => {
    await unlockAudio();
    playSignalChime('BULLISH');
  };

  return (
    <div className="space-y-4 max-w-full pb-20 sm:pb-4">
      {/* Toast Notice for Quick Paper Execution */}
      {quickOrderNotice && (
        <div className="bg-emerald-900/90 border border-emerald-500 text-emerald-100 px-4 py-2.5 rounded-xl shadow-lg flex items-center justify-between text-xs sm:text-sm animate-fade-in">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-300" />
            <span>{quickOrderNotice}</span>
          </div>
          {onNavigateToTab && (
            <button
              onClick={() => onNavigateToTab('paper')}
              className="text-xs underline hover:text-white font-mono"
            >
              View in Paper Account →
            </button>
          )}
        </div>
      )}

      {/* Visible In-App Notification Toast for Signal Pings */}
      {inTabSignalToast && (
        <div
          id="xauusd-live-signal-toast"
          className={`px-4 py-3 rounded-xl border flex items-center justify-between gap-3 shadow-xl animate-in fade-in slide-in-from-top-2 duration-300 ${
            inTabSignalToast.direction === 'BULLISH'
              ? 'bg-emerald-950/95 border-emerald-500/60 text-emerald-100'
              : 'bg-rose-950/95 border-rose-500/60 text-rose-100'
          }`}
        >
          <div className="flex items-center gap-3">
            <span
              className={`w-3.5 h-3.5 rounded-full shrink-0 animate-ping ${
                inTabSignalToast.direction === 'BULLISH' ? 'bg-emerald-400' : 'bg-rose-400'
              }`}
            />
            <div>
              <div className="font-bold text-xs sm:text-sm text-white flex items-center gap-2">
                <span>{inTabSignalToast.title}</span>
                <span className="text-[10px] font-mono opacity-70">
                  {new Date(inTabSignalToast.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                </span>
              </div>
              <div className="text-[11px] sm:text-xs opacity-90 mt-0.5">{inTabSignalToast.body}</div>
            </div>
          </div>
          <button
            id="dismiss-xauusd-signal-toast-btn"
            onClick={() => setInTabSignalToast(null)}
            className="text-xs px-2.5 py-1 rounded bg-slate-800/80 hover:bg-slate-700 text-slate-200 shrink-0 font-medium transition-colors"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* ========================================================================= */}
      {/* BACKGROUND ALERTS & AUDIO CONTROL BANNER */}
      {/* ========================================================================= */}
      <div className="bg-white border border-[#E6DDCF] rounded-xl p-3 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-lg bg-[#FDF4DC] border border-[#F3DA90] text-[#845306] shrink-0">
            <Radio className="w-4 h-4 sm:w-5 sm:h-5 animate-pulse text-[#B8860B]" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs sm:text-sm font-bold text-[#1C1917]">
                Background Audio &amp; System Alerts
              </span>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-[#FDF4DC] text-[#845306] border border-[#F3DA90] font-bold">
                ⚡ Unthrottled Worker Active
              </span>
            </div>
            <p className="text-[11px] sm:text-xs text-[#78716C] mt-0.5">
              Notification sounds and lockscreen alerts trigger reliably even when this tab is in the background or minimized.
            </p>
          </div>
        </div>

        {/* Action Controls for Audio & Notifications */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={handleTestAudio}
            className="px-2.5 py-1.5 rounded-lg bg-[#F5EFEB] hover:bg-[#EFE8DC] text-[#1C1917] border border-[#E6DDCF] text-xs font-semibold flex items-center gap-1.5 transition-colors touch-manipulation min-h-[38px]"
            title="Play sample chime to confirm audio is active"
          >
            <Volume2 className="w-3.5 h-3.5 text-[#B8860B]" />
            <span>Test Sound</span>
          </button>

          {notificationPermission !== 'granted' ? (
            <button
              onClick={handleRequestNotifications}
              className="px-3 py-1.5 rounded-lg bg-gradient-to-r from-[#D4AF37] to-[#C59B27] hover:from-[#E5C158] hover:to-[#D4AF37] text-[#1C1917] text-xs font-black flex items-center gap-1.5 shadow-sm transition-colors touch-manipulation min-h-[38px]"
            >
              <Bell className="w-3.5 h-3.5 text-[#1C1917]" />
              <span>Enable Background Alerts</span>
            </button>
          ) : (
            <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-50 border border-emerald-300 text-emerald-800 text-xs font-semibold">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
              <span>Background Alerts Active</span>
            </div>
          )}
        </div>
      </div>

      {/* ========================================================================= */}
      {/* TOP HEADER CARD: Asset Info, Live Quote & View Switcher */}
      {/* ========================================================================= */}
      <div className="bg-[#FFFDF7] border border-[#E6DDCF] rounded-xl p-3.5 sm:p-5 shadow-sm relative overflow-hidden">
        <div className="absolute top-0 right-0 w-96 h-96 bg-[#D4AF37]/5 rounded-full blur-3xl pointer-events-none -mr-20 -mt-20" />

        <div className="flex flex-col gap-3 sm:gap-4 relative z-10">
          {/* Row 1: Asset Info & Live Price */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-xl bg-[#FDF4DC] border border-[#F3DA90] flex items-center justify-center text-[#845306] font-black text-base sm:text-lg shadow-inner">
                AU
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h1 className="text-lg sm:text-2xl font-black text-[#1C1917] tracking-tight flex items-center gap-1.5 sm:gap-2">
                    XAU/USD
                    <span className="text-[10px] sm:text-xs font-semibold px-2 py-0.5 rounded-full bg-[#FDF4DC] text-[#845306] border border-[#F3DA90] tracking-normal">
                      Gold Daytrade
                    </span>
                  </h1>
                </div>
                <div className="text-[11px] sm:text-xs text-[#78716C] flex items-center gap-1.5 sm:gap-2 mt-0.5 flex-wrap">
                  <span className="text-[#845306] font-semibold">{entryTimeframe} Entry + {trendTimeframe} Reference TK Cross (Pure Ichimoku)</span>
                  <span>•</span>
                  <span className="text-emerald-700 font-semibold flex items-center gap-0.5">
                    <Check className="w-3 h-3 text-emerald-600" /> 1-Month Optimizer
                  </span>
                  <span>•</span>
                  <span className="font-mono text-[10px] sm:text-[11px] text-[#A8A29E]">
                    {lastUpdated.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                  </span>
                </div>
              </div>
            </div>

            {/* Price Pill */}
            <div className="flex items-baseline gap-2 px-3 py-1.5 rounded-xl bg-white border border-[#E6DDCF] shadow-sm">
              <span className="text-xl sm:text-3xl font-black text-[#1C1917] font-mono tracking-tight">
                ${(currentSpotPrice ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </span>
              <span className={`text-[11px] sm:text-xs font-bold font-mono flex items-center ${(dayChange ?? 0) >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                {(dayChange ?? 0) >= 0 ? <ArrowUpRight className="w-3.5 h-3.5 mr-0.5" /> : <ArrowDownRight className="w-3.5 h-3.5 mr-0.5" />}
                {(dayChange ?? 0) >= 0 ? `+${(dayChange ?? 0).toFixed(2)}` : (dayChange ?? 0).toFixed(2)} ({formatPercent(dayChangePct)})
              </span>
            </div>
          </div>

          {/* Row 2: View Switcher Tabs & Trend/Entry Timeframe Controls */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-2 border-t border-[#E6DDCF]">
            {/* View Mode Switcher: Mobile Segmented Control */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="grid grid-cols-2 sm:flex sm:items-center bg-[#F5EFEB] rounded-xl p-1 border border-[#E6DDCF] w-full sm:w-auto">
                <button
                  onClick={() => setViewMode('live')}
                  className={`py-2 px-3 sm:px-3.5 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 touch-manipulation min-h-[42px] ${
                    viewMode === 'live'
                      ? 'bg-gradient-to-r from-[#D4AF37] to-[#C59B27] text-[#1C1917] shadow-sm font-black'
                      : 'text-[#78716C] hover:text-[#1C1917] hover:bg-[#FAF7F2]'
                  }`}
                >
                  <Zap className="w-3.5 h-3.5 text-[#1C1917]" />
                  <span>Live {entryTimeframe}+{trendTimeframe}</span>
                </button>
                <button
                  onClick={() => setViewMode('backtest')}
                  className={`py-2 px-3 sm:px-3.5 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 touch-manipulation min-h-[42px] ${
                    viewMode === 'backtest'
                      ? 'bg-gradient-to-r from-[#D4AF37] to-[#C59B27] text-[#1C1917] shadow-sm font-black'
                      : 'text-[#78716C] hover:text-[#1C1917] hover:bg-[#FAF7F2]'
                  }`}
                >
                  <Trophy className="w-3.5 h-3.5 text-[#845306]" />
                  <span>Strategy Optimizer</span>
                </button>
                <button
                  onClick={() => setViewMode('split')}
                  className={`hidden md:flex py-2 px-3.5 rounded-lg text-xs font-bold transition-all items-center justify-center gap-1.5 ${
                    viewMode === 'split'
                      ? 'bg-[#D4AF37] text-[#1C1917] shadow-sm font-black'
                      : 'text-[#78716C] hover:text-[#1C1917] hover:bg-[#FAF7F2]'
                  }`}
                >
                  <Sliders className="w-3.5 h-3.5" />
                  <span>Split View</span>
                </button>

                {onNavigateToTab && (
                  <button
                    onClick={() => onNavigateToTab('daily-log')}
                    className="py-2 px-3 rounded-lg text-xs font-semibold bg-[#F5EFEB] hover:bg-[#EFE8DC] text-[#7E5E14] border border-[#E6DDCF] flex items-center gap-1.5 transition-colors touch-manipulation"
                    title="Open Trading Journal / Daily Log spreadsheet"
                  >
                    <BookOpen className="w-3.5 h-3.5 text-[#B8860B]" />
                    <span>Daily Log / Sheet</span>
                  </button>
                )}
              </div>

              {/* Entry Timeframe Controls */}
              <div className="flex items-center bg-[#F5EFEB] rounded-xl p-1 border border-[#E6DDCF] text-xs font-mono">
                <span className="text-[#845306] px-2 text-[10px] sm:text-[11px] font-bold uppercase tracking-wider">
                  Entry:
                </span>
                {(['1M', '5M', '1HR'] as const).map(tf => (
                  <button
                    key={tf}
                    onClick={() => {
                      setEntryTimeframe(tf);
                      setChartIntervalBottom(tf === '1M' ? '1' : tf === '5M' ? '5' : '60');
                      if (chartLayout === 'single') {
                        setChartInterval(tf === '1M' ? '1' : tf === '5M' ? '5' : '60');
                      }
                    }}
                    className={`py-1 px-2.5 rounded-lg text-xs font-bold transition-all min-h-[36px] ${
                      entryTimeframe === tf
                        ? 'bg-gradient-to-r from-[#D4AF37] to-[#C59B27] text-[#1C1917] shadow-xs font-black'
                        : 'text-[#78716C] hover:text-[#1C1917] hover:bg-[#FAF7F2]'
                    }`}
                  >
                    {tf}
                  </button>
                ))}
              </div>

              {/* Reference / Trend Timeframe Selection */}
              <div className="flex items-center bg-[#F5EFEB] rounded-xl p-1 border border-[#E6DDCF] text-xs font-mono">
                <span className="text-[#845306] px-2 text-[10px] sm:text-[11px] font-bold uppercase tracking-wider">
                  Ref Trend:
                </span>
                {(['30M', '15M', '1D'] as const).map(tf => (
                  <button
                    key={tf}
                    onClick={() => {
                      setTrendTimeframe(tf);
                      setChartIntervalTop(tf === '30M' ? '30' : tf === '15M' ? '15' : 'D');
                    }}
                    className={`py-1 px-2.5 rounded-lg text-xs font-bold transition-all min-h-[36px] ${
                      trendTimeframe === tf
                        ? 'bg-[#D4AF37] text-[#1C1917] shadow-xs font-black'
                        : 'text-[#78716C] hover:text-[#1C1917] hover:bg-[#FAF7F2]'
                    }`}
                  >
                    {tf}
                  </button>
                ))}
              </div>
            </div>

            {/* Quick Action Buttons */}
            <div className="flex items-center justify-between sm:justify-end gap-2">
              {/* Sound Toggle */}
              <button
                onClick={() => {
                  unlockAudio();
                  setSoundEnabled(!soundEnabled);
                }}
                title={soundEnabled ? 'Mute Signal Audio Chimes' : 'Enable Signal Audio Chimes'}
                className={`p-2.5 rounded-lg border transition-colors touch-manipulation min-h-[42px] min-w-[42px] flex items-center justify-center ${
                  soundEnabled 
                    ? 'bg-amber-500/10 border-amber-500/30 text-amber-300' 
                    : 'bg-slate-900 border-slate-800 text-slate-500 hover:text-slate-300'
                }`}
              >
                {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
              </button>

              {/* Refresh Button */}
              <button
                onClick={() => fetchGoldData(false)}
                disabled={isRefreshing}
                title="Refresh Quotes and Candles"
                className="p-2.5 rounded-lg bg-slate-900 border border-slate-800 text-slate-400 hover:text-white hover:bg-slate-800 transition-colors disabled:opacity-50 touch-manipulation min-h-[42px] min-w-[42px] flex items-center justify-center"
              >
                <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin text-amber-400' : ''}`} />
              </button>

              {/* Quick Log Trade */}
              <button
                onClick={() => onOpenNewPositionWithTicker('XAUUSD', currentSpotPrice)}
                className="px-3 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 shadow-md transition-colors touch-manipulation min-h-[42px]"
              >
                <Plus className="w-4 h-4" />
                <span>Log Trade</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* 1. XAUUSD 15M ICHIMOKU + BB (20,2) + VOL MA(20) LIVE SIGNAL CARD */}
      {/* ========================================================================= */}
      {(viewMode === 'live' || viewMode === 'split') && (
        <div className="bg-white rounded-xl border border-[#E6DDCF] shadow-xs overflow-hidden">
          <div className="p-4 bg-[#FAF7F2] border-b border-[#E6DDCF] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[#FDF4DC] border border-[#F3DA90] flex items-center justify-center shrink-0">
                <Cloud className="w-4 h-4 text-amber-700" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-bold text-[#1C1917]">
                    XAUUSD 15M Strategy Live Check
                  </h3>
                  <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-[#FDF4DC] text-[#845306] border border-[#F3DA90]">
                    Ichimoku (9,26,52,26) • BB (20,2) • Vol MA(20)
                  </span>
                </div>
                <p className="text-[11px] text-[#57534E] font-mono mt-0.5">
                  Closed 15M Bar: ${confluence15m.closedCandleClose.toFixed(2)} (
                  <span className={confluence15m.isGreenCandle ? 'text-emerald-700 font-bold' : 'text-rose-700 font-bold'}>
                    {confluence15m.isGreenCandle ? 'GREEN' : 'RED'}
                  </span>
                  ) • Live: ${currentSpotPrice.toFixed(2)} • Vol: {confluence15m.barVolume.toFixed(0)} / MA20: {confluence15m.volMA20.toFixed(0)} ({confluence15m.volumeRatio.toFixed(2)}x)
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {confluence15m.isMasterEntryTriggered ? (
                <span className="px-2.5 py-1 rounded-md bg-emerald-100 text-emerald-900 border border-emerald-300 font-mono font-bold text-xs flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" /> 15M BUY TRIGGERED (3/3)
                </span>
              ) : confluence15m.isMasterExitTriggered ? (
                <span className="px-2.5 py-1 rounded-md bg-rose-100 text-rose-900 border border-rose-300 font-mono font-bold text-xs flex items-center gap-1.5">
                  <TrendingDown className="w-4 h-4 text-rose-600" /> 15M SELL TRIGGERED (3/3)
                </span>
              ) : confluence15m.buyOutlierRedVolSL ? (
                <span className="px-2.5 py-1 rounded-md bg-rose-100 text-rose-900 border border-rose-300 font-mono font-bold text-xs flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4 text-rose-600" /> RED VOL OUTLIER SL
                </span>
              ) : confluence15m.sellOutlierGreenVolSL ? (
                <span className="px-2.5 py-1 rounded-md bg-emerald-100 text-emerald-900 border border-emerald-300 font-mono font-bold text-xs flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4 text-emerald-600" /> GREEN VOL OUTLIER SL
                </span>
              ) : (
                <span className="px-2.5 py-1 rounded-md bg-white text-[#57534E] border border-[#E6DDCF] font-mono font-semibold text-xs">
                  BUY {confluence15m.buyRulesPassedCount}/3 • SELL {confluence15m.sellRulesPassedCount}/3
                </span>
              )}
            </div>
          </div>

          <div className="p-4 grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* BUY Checklist */}
            <div className="bg-[#FFFDF7] border border-[#E6DDCF] rounded-lg p-3.5 space-y-2.5">
              <div className="flex items-center justify-between border-b border-[#E6DDCF] pb-2">
                <span className="text-xs font-bold text-emerald-800 flex items-center gap-1.5">
                  <TrendingUp className="w-4 h-4 text-emerald-600" /> BUY Rules ({confluence15m.buyRulesPassedCount}/3)
                </span>
                <button
                  onClick={() => handleQuickTrade('LONG', currentSpotPrice, confluence15m.buyOutlierSLPrice > 0 ? confluence15m.buyOutlierSLPrice : dynamicStopLoss)}
                  className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold transition-colors"
                >
                  Quick BUY
                </button>
              </div>
              <div className="space-y-1.5 text-xs font-mono">
                <div className={`p-2 rounded border flex items-center justify-between ${confluence15m.touchedUpperBB ? 'bg-emerald-50 border-emerald-300 text-emerald-900' : 'bg-white border-[#E6DDCF] text-[#57534E]'}`}>
                  <span>1. High (${confluence15m.barHigh.toFixed(2)}) &gt;= Upper BB (${confluence15m.upperBB.toFixed(2)})</span>
                  <span className="font-bold">{confluence15m.touchedUpperBB ? 'PASS' : 'WAIT'}</span>
                </div>
                <div className={`p-2 rounded border flex items-center justify-between ${confluence15m.tkAboveMidBB ? 'bg-emerald-50 border-emerald-300 text-emerald-900' : 'bg-white border-[#E6DDCF] text-[#57534E]'}`}>
                  <span>2. T ({confluence15m.tenkan.toFixed(2)}) &amp; K ({confluence15m.kijun.toFixed(2)}) &gt; Mid BB (${confluence15m.midBB.toFixed(2)})</span>
                  <span className="font-bold">{confluence15m.tkAboveMidBB ? 'PASS' : 'WAIT'}</span>
                </div>
                <div className={`p-2 rounded border flex items-center justify-between ${confluence15m.volGreenAboveMA ? 'bg-emerald-50 border-emerald-300 text-emerald-900' : 'bg-white border-[#E6DDCF] text-[#57534E]'}`}>
                  <span>3. Green Vol &gt; MA(20) ({confluence15m.volumeRatio.toFixed(2)}x)</span>
                  <span className="font-bold">{confluence15m.volGreenAboveMA ? 'PASS' : 'WAIT'}</span>
                </div>
              </div>
              <div className={`p-2 rounded border text-[11px] font-mono flex items-center justify-between ${confluence15m.buyOutlierRedVolSL ? 'bg-rose-100 border-rose-300 text-rose-900 font-bold' : 'bg-[#FAF7F2] border-[#E6DDCF] text-[#57534E]'}`}>
                <span>BUY SL (Red Vol Outlier vs Prev G: {confluence15m.maxPrevGreenVol.toFixed(0)})</span>
                <span>{confluence15m.buyOutlierRedVolSL ? `TRIGGERED ($${confluence15m.buyOutlierSLPrice.toFixed(2)})` : confluence15m.buyOutlierSLPrice > 0 ? `Ref $${confluence15m.buyOutlierSLPrice.toFixed(2)}` : 'Safe'}</span>
              </div>
            </div>

            {/* SELL Checklist */}
            <div className="bg-[#FFFDF7] border border-[#E6DDCF] rounded-lg p-3.5 space-y-2.5">
              <div className="flex items-center justify-between border-b border-[#E6DDCF] pb-2">
                <span className="text-xs font-bold text-rose-800 flex items-center gap-1.5">
                  <TrendingDown className="w-4 h-4 text-rose-600" /> SELL Rules ({confluence15m.sellRulesPassedCount}/3)
                </span>
                <button
                  onClick={() => handleQuickTrade('SHORT', currentSpotPrice, confluence15m.sellOutlierSLPrice > 0 ? confluence15m.sellOutlierSLPrice : dynamicShortStopLoss)}
                  className="px-2.5 py-1 rounded bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold transition-colors"
                >
                  Quick SELL
                </button>
              </div>
              <div className="space-y-1.5 text-xs font-mono">
                <div className={`p-2 rounded border flex items-center justify-between ${confluence15m.touchedLowerBB ? 'bg-rose-50 border-rose-300 text-rose-900' : 'bg-white border-[#E6DDCF] text-[#57534E]'}`}>
                  <span>1. Low (${confluence15m.barLow.toFixed(2)}) &lt;= Lower BB (${confluence15m.lowerBB.toFixed(2)})</span>
                  <span className="font-bold">{confluence15m.touchedLowerBB ? 'PASS' : 'WAIT'}</span>
                </div>
                <div className={`p-2 rounded border flex items-center justify-between ${confluence15m.tkBelowMidBB ? 'bg-rose-50 border-rose-300 text-rose-900' : 'bg-white border-[#E6DDCF] text-[#57534E]'}`}>
                  <span>2. T ({confluence15m.tenkan.toFixed(2)}) &amp; K ({confluence15m.kijun.toFixed(2)}) &lt; Mid BB (${confluence15m.midBB.toFixed(2)})</span>
                  <span className="font-bold">{confluence15m.tkBelowMidBB ? 'PASS' : 'WAIT'}</span>
                </div>
                <div className={`p-2 rounded border flex items-center justify-between ${confluence15m.volAboveMA ? 'bg-rose-50 border-rose-300 text-rose-900' : 'bg-white border-[#E6DDCF] text-[#57534E]'}`}>
                  <span>3. Volume &gt; MA(20) ({confluence15m.volumeRatio.toFixed(2)}x)</span>
                  <span className="font-bold">{confluence15m.volAboveMA ? 'PASS' : 'WAIT'}</span>
                </div>
              </div>
              <div className={`p-2 rounded border text-[11px] font-mono flex items-center justify-between ${confluence15m.sellOutlierGreenVolSL ? 'bg-emerald-100 border-emerald-300 text-emerald-900 font-bold' : 'bg-[#FAF7F2] border-[#E6DDCF] text-[#57534E]'}`}>
                <span>SELL SL (Green Vol Outlier vs Prev R: {confluence15m.maxPrevRedVol.toFixed(0)})</span>
                <span>{confluence15m.sellOutlierGreenVolSL ? `TRIGGERED ($${confluence15m.sellOutlierSLPrice.toFixed(2)})` : confluence15m.sellOutlierSLPrice > 0 ? `Ref $${confluence15m.sellOutlierSLPrice.toFixed(2)}` : 'Safe'}</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* 2. STRATEGY OPTIMIZER & ACCURACY STATS ("WHAT STRATEGY HAS THE MOST STATS") */}
      {/* ========================================================================= */}
      {(viewMode === 'backtest' || viewMode === 'split') && (
        <div className="space-y-4">
          {/* Winner Banner: Declares the strategy with the most stats */}
          <div className="bg-gradient-to-r from-[#FFFDF7] via-[#FAF7F2] to-[#F5EFEB] border-2 border-[#D4AF37] rounded-xl p-3.5 sm:p-6 shadow-sm relative overflow-hidden">
            <div className="absolute -right-10 -bottom-10 w-64 h-64 bg-amber-500/10 rounded-full blur-3xl pointer-events-none" />

            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 relative z-10">
              <div className="flex items-start gap-3 sm:gap-3.5">
                <div className="p-2.5 sm:p-3 rounded-2xl bg-amber-100 border border-amber-300 text-amber-800 shadow-inner shrink-0">
                  <Trophy className="w-6 h-6 sm:w-8 sm:h-8 text-amber-600 animate-pulse" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[10px] sm:text-xs font-black px-2 py-0.5 rounded-full bg-gradient-to-r from-[#D4AF37] to-[#C59B27] text-[#1C1917] uppercase tracking-wide shadow-2xs">
                      #1 Top Performing Strategy
                    </span>
                    <span className="text-[10px] sm:text-xs text-[#845306] font-mono flex items-center gap-1.5 bg-white px-2 py-0.5 rounded-md border border-[#E6DDCF]">
                      <Calendar className="w-3 h-3 text-amber-600" />
                      {backtestResults.periodLabel || 'Last Week (Aug 31 – Sep 5, 2026)'}
                    </span>
                  </div>
                  <h2 className="text-base sm:text-2xl font-black text-[#1C1917] tracking-tight mt-1">
                    {backtestResults.topStrategy.name}
                  </h2>
                  <p className="text-xs sm:text-sm text-[#57534E] mt-1 max-w-3xl leading-relaxed">
                    All strategies strictly enforce that <strong>entries must trade over the last candle close with all confluences</strong> (Buy Stop breakout confirmation). Requiring higher-timeframe trend alignment plus candle breakout verification protects against false reversals and gap-down traps.
                  </p>
                </div>
              </div>

              {/* Top Stats Highlight Cards */}
              <div className="grid grid-cols-3 gap-2 sm:gap-3 shrink-0">
                <div className="bg-white border border-[#E6DDCF] rounded-xl p-2 sm:p-3 text-center shadow-xs">
                  <span className="text-[9px] sm:text-[10px] text-[#78716C] block font-semibold uppercase">Win Rate</span>
                  <span className="text-lg sm:text-2xl font-black text-emerald-700 font-mono">
                    {backtestResults.topStrategy.winRatePct}%
                  </span>
                  <span className="text-[9px] sm:text-[10px] text-[#A8A29E] block font-mono">
                    {backtestResults.topStrategy.winningTrades}W / {backtestResults.topStrategy.losingTrades}L
                  </span>
                </div>

                <div className="bg-white border border-[#E6DDCF] rounded-xl p-2 sm:p-3 text-center shadow-xs">
                  <span className="text-[9px] sm:text-[10px] text-[#78716C] block font-semibold uppercase">Profit Factor</span>
                  <span className="text-lg sm:text-2xl font-black text-[#B8860B] font-mono">
                    {backtestResults.topStrategy.profitFactor}x
                  </span>
                  <span className="text-[9px] sm:text-[10px] text-[#A8A29E] block font-mono">
                    {backtestResults.topStrategy.winLossRatio}x R:R
                  </span>
                </div>

                <div className="bg-white border border-[#E6DDCF] rounded-xl p-2 sm:p-3 text-center shadow-xs">
                  <span className="text-[9px] sm:text-[10px] text-[#78716C] block font-semibold uppercase">Net Profit</span>
                  <span className={`text-lg sm:text-2xl font-black font-mono ${backtestResults.topStrategy.netProfitDollar >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                    {backtestResults.topStrategy.netProfitDollar >= 0 
                      ? `+$${backtestResults.topStrategy.netProfitDollar.toLocaleString()}` 
                      : `-$${Math.abs(backtestResults.topStrategy.netProfitDollar).toLocaleString()}`}
                  </span>
                  <span className={`text-[9px] sm:text-[10px] block font-mono ${backtestResults.topStrategy.netProfitPct >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                    {backtestResults.topStrategy.netProfitPct >= 0 
                      ? `+${backtestResults.topStrategy.netProfitPct}%` 
                      : `${backtestResults.topStrategy.netProfitPct}%`}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Strategy Optimizer Leaderboard Table */}
          <div className="bg-white border border-[#E6DDCF] rounded-xl shadow-sm overflow-hidden">
            <div className="p-3.5 sm:p-4 bg-[#FAF7F2] border-b border-[#E6DDCF] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm sm:text-base font-bold text-[#1C1917] flex items-center gap-2">
                  <BarChart3 className="w-4 h-4 text-[#B8860B]" />
                  Strategy Leaderboard (Ranked by Stats)
                </h3>
                <p className="text-[11px] sm:text-xs text-[#78716C]">
                  Click any strategy below to inspect its equity curve, entry/exit blueprint, and trade log.
                </p>
              </div>

              {/* Sort controls, Entry & Trend Timeframes & Re-run button */}
              <div className="flex items-center gap-2 flex-wrap justify-between sm:justify-end">
                {/* Entry Timeframe toggle for backtest */}
                <div className="flex items-center bg-[#F5EFEB] rounded-lg p-1 border border-[#E6DDCF] text-xs">
                  <span className="text-[#845306] px-1.5 font-mono text-[9px] sm:text-[10px] font-bold">ENTRY:</span>
                  {(['1M', '5M', '1HR'] as const).map(tf => (
                    <button
                      key={tf}
                      onClick={() => {
                        setEntryTimeframe(tf);
                        setChartIntervalBottom(tf === '1M' ? '1' : tf === '5M' ? '5' : '60');
                      }}
                      className={`px-2 py-1 rounded font-semibold text-[11px] touch-manipulation transition-colors ${entryTimeframe === tf ? 'bg-gradient-to-r from-[#D4AF37] to-[#C59B27] text-[#1C1917] font-bold shadow-2xs' : 'text-[#78716C] hover:text-[#1C1917]'}`}
                    >
                      {tf}
                    </button>
                  ))}
                </div>

                {/* Reference Trend Timeframe toggle for backtest */}
                <div className="flex items-center bg-[#F5EFEB] rounded-lg p-1 border border-[#E6DDCF] text-xs">
                  <span className="text-[#845306] px-1.5 font-mono text-[9px] sm:text-[10px] font-bold">REF:</span>
                  {(['30M', '15M', '1D'] as const).map(tf => (
                    <button
                      key={tf}
                      onClick={() => {
                        setTrendTimeframe(tf);
                        setChartIntervalTop(tf === '30M' ? '30' : tf === '15M' ? '15' : 'D');
                      }}
                      className={`px-2 py-1 rounded font-semibold text-[11px] touch-manipulation transition-colors ${trendTimeframe === tf ? 'bg-gradient-to-r from-[#D4AF37] to-[#C59B27] text-[#1C1917] font-bold shadow-2xs' : 'text-[#78716C] hover:text-[#1C1917]'}`}
                    >
                      {tf}
                    </button>
                  ))}
                </div>

                <div className="flex items-center bg-[#F5EFEB] rounded-lg p-1 border border-[#E6DDCF] text-xs">
                  <span className="text-[#78716C] px-1.5 font-mono text-[9px] sm:text-[10px] font-bold">SORT:</span>
                  <button
                    onClick={() => setSortBy('SCORE')}
                    className={`px-2 py-1 rounded font-semibold text-[11px] touch-manipulation transition-colors ${sortBy === 'SCORE' ? 'bg-[#1C1917] text-white font-bold' : 'text-[#78716C] hover:text-[#1C1917]'}`}
                  >
                    Score
                  </button>
                  <button
                    onClick={() => setSortBy('WINRATE')}
                    className={`px-2 py-1 rounded font-semibold text-[11px] touch-manipulation transition-colors ${sortBy === 'WINRATE' ? 'bg-[#1C1917] text-white font-bold' : 'text-[#78716C] hover:text-[#1C1917]'}`}
                  >
                    Win%
                  </button>
                  <button
                    onClick={() => setSortBy('PROFIT_FACTOR')}
                    className={`px-2 py-1 rounded font-semibold text-[11px] touch-manipulation transition-colors ${sortBy === 'PROFIT_FACTOR' ? 'bg-[#1C1917] text-white font-bold' : 'text-[#78716C] hover:text-[#1C1917]'}`}
                  >
                    PF
                  </button>
                </div>

                <button
                  onClick={handleTriggerBacktest}
                  disabled={isBacktesting}
                  className="px-3 py-1.5 bg-gradient-to-r from-[#D4AF37] to-[#C59B27] hover:from-[#E5C158] hover:to-[#D4AF37] text-[#1C1917] rounded-lg text-xs font-bold flex items-center gap-1.5 shadow-sm transition-all disabled:opacity-50 touch-manipulation min-h-[36px]"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isBacktesting ? 'animate-spin' : ''}`} />
                  <span>Re-Run</span>
                </button>
              </div>
            </div>

            {/* Mobile View: High-Density Strategy Cards (< md) */}
            <div className="md:hidden p-3 space-y-2.5">
              {sortedStrategies.map((strat, idx) => {
                const isSelected = strat.id === selectedStrategyId;
                const isTop = strat.id === backtestResults.topStrategy.id;

                return (
                  <div
                    key={`mob-strat-${strat.id}`}
                    onClick={() => setSelectedStrategyId(strat.id)}
                    className={`p-3 rounded-xl border transition-all cursor-pointer ${
                      isSelected
                        ? 'bg-amber-50/80 border-[#D4AF37] shadow-xs'
                        : 'bg-[#FFFDF7] border-[#E6DDCF] hover:bg-[#FAF7F2]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className={`inline-flex items-center justify-center w-5 h-5 rounded-full font-black text-[10px] ${
                          idx === 0 
                            ? 'bg-gradient-to-r from-[#D4AF37] to-[#C59B27] text-[#1C1917]' 
                            : idx === 1 
                            ? 'bg-[#EFE8DC] text-[#1C1917]' 
                            : 'bg-[#F5EFEB] text-[#78716C]'
                        }`}>
                          {idx + 1}
                        </span>
                        <div>
                          <span className="font-bold text-[#1C1917] text-xs block">{strat.name}</span>
                          <span className="text-[9px] font-mono text-[#845306]">{strat.timeframeTag}</span>
                        </div>
                      </div>

                      {isTop && (
                        <span className="text-[9px] px-1.5 py-0.5 rounded bg-gradient-to-r from-[#D4AF37] to-[#C59B27] text-[#1C1917] font-black flex items-center gap-0.5 shadow-2xs">
                          <Trophy className="w-2.5 h-2.5" /> TOP
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-4 gap-1.5 mt-2.5 pt-2 border-t border-[#E6DDCF] font-mono text-center">
                      <div className="bg-white border border-[#E6DDCF] p-1 rounded">
                        <span className="text-[8px] text-[#78716C] block">Win Rate</span>
                        <span className="text-xs font-black text-emerald-700">{strat.winRatePct}%</span>
                      </div>
                      <div className="bg-white border border-[#E6DDCF] p-1 rounded">
                        <span className="text-[8px] text-[#78716C] block">Profit Factor</span>
                        <span className="text-xs font-black text-[#B8860B]">{strat.profitFactor}x</span>
                      </div>
                      <div className="bg-white border border-[#E6DDCF] p-1 rounded">
                        <span className="text-[8px] text-[#78716C] block">Trades</span>
                        <span className="text-xs font-bold text-[#1C1917]">{strat.totalTrades}</span>
                      </div>
                      <div className="bg-white border border-[#E6DDCF] p-1 rounded">
                        <span className="text-[8px] text-[#78716C] block">Net PnL</span>
                        <span className={`text-xs font-black ${strat.netProfitDollar >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                          {strat.netProfitDollar >= 0 ? `+$${strat.netProfitDollar}` : `-$${Math.abs(strat.netProfitDollar)}`}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop View: Full Leaderboard Table (>= md) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="bg-[#FAF7F2] text-[#78716C] uppercase tracking-wider font-mono border-b border-[#E6DDCF] text-[10px]">
                    <th className="py-2.5 px-4">Rank</th>
                    <th className="py-2.5 px-4">Strategy &amp; Indicator Combo</th>
                    <th className="py-2.5 px-4 text-center">Timeframe</th>
                    <th className="py-2.5 px-4 text-right">Win Rate</th>
                    <th className="py-2.5 px-4 text-right">Profit Factor</th>
                    <th className="py-2.5 px-4 text-right">Trades (W/L)</th>
                    <th className="py-2.5 px-4 text-right">Net Profit ($)</th>
                    <th className="py-2.5 px-4 text-right">Max Drawdown</th>
                    <th className="py-2.5 px-4 text-center">Score</th>
                    <th className="py-2.5 px-4 text-center">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6DDCF] font-mono">
                  {sortedStrategies.map((strat, idx) => {
                    const isSelected = strat.id === selectedStrategyId;
                    const isTop = strat.id === backtestResults.topStrategy.id;

                    return (
                      <tr
                        key={strat.id}
                        onClick={() => setSelectedStrategyId(strat.id)}
                        className={`cursor-pointer transition-colors ${
                          isSelected 
                            ? 'bg-amber-50/70 hover:bg-amber-50' 
                            : 'hover:bg-[#FAF7F2]'
                        }`}
                      >
                        {/* Rank */}
                        <td className="py-3 px-4">
                          <span className={`inline-flex items-center justify-center w-6 h-6 rounded-full font-black text-xs ${
                            idx === 0 
                              ? 'bg-gradient-to-r from-[#D4AF37] to-[#C59B27] text-[#1C1917]' 
                              : idx === 1 
                              ? 'bg-[#EFE8DC] text-[#1C1917]' 
                              : idx === 2 
                              ? 'bg-[#FAF7F2] text-[#845306] border border-[#E6DDCF]' 
                              : 'bg-[#F5EFEB] text-[#78716C]'
                          }`}>
                            {idx + 1}
                          </span>
                        </td>

                        {/* Strategy Name & Details */}
                        <td className="py-3 px-4 font-sans">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-[#1C1917] text-sm">{strat.name}</span>
                            {isTop && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-gradient-to-r from-[#D4AF37] to-[#C59B27] text-[#1C1917] font-black flex items-center gap-0.5 shadow-2xs">
                                <Trophy className="w-2.5 h-2.5" /> TOP
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-[#78716C] mt-0.5 flex flex-wrap gap-1">
                            {strat.indicatorsUsed.map((ind, i) => (
                              <span key={i} className="px-1.5 py-0.2 rounded bg-[#F5EFEB] text-[#57534E] border border-[#E6DDCF] text-[10px]">
                                {ind}
                              </span>
                            ))}
                          </div>
                        </td>

                        {/* Timeframe */}
                        <td className="py-3 px-4 text-center">
                          <span className={`text-[10px] px-2 py-0.5 rounded font-bold ${
                            strat.timeframeTag.includes('DUAL') 
                              ? 'bg-amber-100 text-[#845306] border border-amber-300' 
                              : 'bg-[#F5EFEB] text-[#57534E] border border-[#E6DDCF]'
                          }`}>
                            {strat.timeframeTag}
                          </span>
                        </td>

                        {/* Win Rate */}
                        <td className="py-3 px-4 text-right">
                          <span className={`font-black text-sm px-2 py-0.5 rounded ${
                            strat.winRatePct >= 75 
                              ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' 
                              : strat.winRatePct >= 60 
                              ? 'text-emerald-700' 
                              : 'text-amber-700'
                          }`}>
                            {strat.winRatePct}%
                          </span>
                        </td>

                        {/* Profit Factor */}
                        <td className="py-3 px-4 text-right font-black text-[#1C1917]">
                          {strat.profitFactor}x
                        </td>

                        {/* Trades */}
                        <td className="py-3 px-4 text-right text-[#57534E]">
                          <span>{strat.totalTrades}</span>
                          <span className="text-[#A8A29E] text-[11px] ml-1">
                            ({strat.winningTrades}W / {strat.losingTrades}L)
                          </span>
                        </td>

                        {/* Net Profit */}
                        <td className="py-3 px-4 text-right">
                          <span className={`font-black ${strat.netProfitDollar >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                            {strat.netProfitDollar >= 0 ? `+$${strat.netProfitDollar.toLocaleString()}` : `-$${Math.abs(strat.netProfitDollar).toLocaleString()}`}
                          </span>
                        </td>

                        {/* Max Drawdown */}
                        <td className="py-3 px-4 text-right text-rose-700 font-bold">
                          {strat.maxDrawdownPct}%
                        </td>

                        {/* Composite Score */}
                        <td className="py-3 px-4 text-center">
                          <span className="px-2 py-0.5 rounded bg-[#FAF7F2] border border-[#E6DDCF] font-black text-[#845306]">
                            {strat.compositeScore}
                          </span>
                        </td>

                        {/* Action */}
                        <td className="py-3 px-4 text-center">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedStrategyId(strat.id);
                            }}
                            className={`px-2.5 py-1 rounded text-xs font-bold transition-all ${
                              isSelected 
                                ? 'bg-gradient-to-r from-[#D4AF37] to-[#C59B27] text-[#1C1917] font-black shadow-2xs' 
                                : 'bg-[#F5EFEB] text-[#1C1917] hover:bg-[#EFE8DC] border border-[#E6DDCF]'
                            }`}
                          >
                            {isSelected ? 'Selected' : 'Inspect'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* DEEP DIVE INSPECTOR FOR SELECTED STRATEGY */}
          {currentSelectedStrategy && (
            <div className="bg-white border border-[#E6DDCF] rounded-xl p-3.5 sm:p-6 shadow-sm space-y-4 sm:space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#E6DDCF] pb-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] sm:text-xs font-mono text-[#845306] uppercase tracking-wider font-bold">
                      Strategy Deep-Dive Analysis
                    </span>
                    <span className="text-[10px] px-2 py-0.5 rounded bg-[#F5EFEB] text-[#57534E] border border-[#E6DDCF] font-bold">
                      {currentSelectedStrategy.timeframeTag}
                    </span>
                  </div>
                  <h3 className="text-base sm:text-xl font-black text-[#1C1917] tracking-tight mt-0.5">
                    {currentSelectedStrategy.name}
                  </h3>
                  <p className="text-xs text-[#78716C] mt-1 max-w-2xl">
                    {currentSelectedStrategy.description}
                  </p>
                </div>

                <div className="flex items-center gap-2 text-xs font-mono text-[#78716C]">
                  <span>Starting Capital: $10,000</span>
                </div>
              </div>

              {/* 8 Metric Cards Grid (Responsive 2x4 on mobile, 8 on desktop) */}
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
                <div className="bg-[#FFFDF7] border border-[#E6DDCF] rounded-xl p-2.5 text-center shadow-2xs">
                  <span className="text-[9px] text-[#78716C] block uppercase font-semibold">Win Rate</span>
                  <span className="text-base sm:text-lg font-black text-emerald-700 font-mono">
                    {currentSelectedStrategy.winRatePct}%
                  </span>
                </div>

                <div className="bg-[#FFFDF7] border border-[#E6DDCF] rounded-xl p-2.5 text-center shadow-2xs">
                  <span className="text-[9px] text-[#78716C] block uppercase font-semibold">Profit Factor</span>
                  <span className="text-base sm:text-lg font-black text-[#B8860B] font-mono">
                    {currentSelectedStrategy.profitFactor}x
                  </span>
                </div>

                <div className="bg-[#FFFDF7] border border-[#E6DDCF] rounded-xl p-2.5 text-center shadow-2xs">
                  <span className="text-[9px] text-[#78716C] block uppercase font-semibold">Net PnL</span>
                  <span className={`text-base sm:text-lg font-black font-mono ${currentSelectedStrategy.netProfitDollar >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                    +${currentSelectedStrategy.netProfitDollar.toLocaleString()}
                  </span>
                </div>

                <div className="bg-[#FFFDF7] border border-[#E6DDCF] rounded-xl p-2.5 text-center shadow-2xs">
                  <span className="text-[9px] text-[#78716C] block uppercase font-semibold">Total Trades</span>
                  <span className="text-base sm:text-lg font-black text-[#1C1917] font-mono">
                    {currentSelectedStrategy.totalTrades}
                  </span>
                </div>

                <div className="bg-[#FFFDF7] border border-[#E6DDCF] rounded-xl p-2.5 text-center shadow-2xs">
                  <span className="text-[9px] text-[#78716C] block uppercase font-semibold">R:R Ratio</span>
                  <span className="text-base sm:text-lg font-black text-[#1C1917] font-mono">
                    {currentSelectedStrategy.winLossRatio}x
                  </span>
                </div>

                <div className="bg-[#FFFDF7] border border-[#E6DDCF] rounded-xl p-2.5 text-center shadow-2xs">
                  <span className="text-[9px] text-[#78716C] block uppercase font-semibold">Drawdown</span>
                  <span className="text-base sm:text-lg font-black text-rose-700 font-mono">
                    {currentSelectedStrategy.maxDrawdownPct}%
                  </span>
                </div>

                <div className="bg-[#FFFDF7] border border-[#E6DDCF] rounded-xl p-2.5 text-center shadow-2xs">
                  <span className="text-[9px] text-[#78716C] block uppercase font-semibold">Streak</span>
                  <span className="text-base sm:text-lg font-black text-emerald-700 font-mono">
                    {currentSelectedStrategy.maxConsecutiveWins}W
                  </span>
                </div>

                <div className="bg-[#FFFDF7] border border-[#E6DDCF] rounded-xl p-2.5 text-center shadow-2xs">
                  <span className="text-[9px] text-[#78716C] block uppercase font-semibold">Avg Hold</span>
                  <span className="text-base sm:text-lg font-black text-[#57534E] font-mono">
                    {currentSelectedStrategy.avgHoldingMinutes}m
                  </span>
                </div>
              </div>

              {/* Visual Interactive Equity Curve Chart (SVG Vector) */}
              <div className="bg-[#FFFDF7] border border-[#E6DDCF] rounded-xl p-3 sm:p-5 shadow-2xs">
                <div className="flex items-center justify-between mb-2 sm:mb-3">
                  <div className="flex items-center gap-1.5 sm:gap-2">
                    <TrendingUp className="w-4 h-4 text-emerald-600" />
                    <span className="text-xs sm:text-sm font-bold text-[#1C1917]">Simulated Account Equity Curve</span>
                  </div>
                  <div className="text-[10px] sm:text-xs font-mono text-[#78716C]">
                    Ending: <strong className="text-emerald-700 font-bold">${currentSelectedStrategy.endingCapital.toLocaleString()}</strong>
                  </div>
                </div>

                {/* SVG Line Chart */}
                <div className="h-36 sm:h-44 w-full relative">
                  {currentSelectedStrategy.equityCurve && currentSelectedStrategy.equityCurve.length > 1 ? (
                    (() => {
                      const curve = currentSelectedStrategy.equityCurve;
                      const equities = curve.map(p => p.equity);
                      const minEq = Math.min(...equities) * 0.98;
                      const maxEq = Math.max(...equities) * 1.02;
                      const range = maxEq - minEq || 1;
                      const width = 1000;
                      const height = 160;

                      const points = curve.map((pt, idx) => {
                        const x = (idx / (curve.length - 1)) * width;
                        const y = height - ((pt.equity - minEq) / range) * height;
                        return `${x.toFixed(1)},${y.toFixed(1)}`;
                      }).join(' ');

                      const areaPoints = `${points} ${width},${height} 0,${height}`;

                      return (
                        <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-full overflow-visible">
                          <defs>
                            <linearGradient id="eqGradient" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="0%" stopColor="#10b981" stopOpacity="0.2" />
                              <stop offset="100%" stopColor="#10b981" stopOpacity="0.0" />
                            </linearGradient>
                          </defs>

                          {/* Horizontal Grid lines */}
                          <line x1="0" y1={height * 0.25} x2={width} y2={height * 0.25} stroke="#E6DDCF" strokeDasharray="4 4" strokeWidth="0.8" />
                          <line x1="0" y1={height * 0.50} x2={width} y2={height * 0.50} stroke="#E6DDCF" strokeDasharray="4 4" strokeWidth="0.8" />
                          <line x1="0" y1={height * 0.75} x2={width} y2={height * 0.75} stroke="#E6DDCF" strokeDasharray="4 4" strokeWidth="0.8" />

                          {/* Shaded Area */}
                          <polygon points={areaPoints} fill="url(#eqGradient)" />

                          {/* Stroke Line */}
                          <polyline
                            fill="none"
                            stroke="#059669"
                            strokeWidth="2.5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            points={points}
                          />

                          {/* Starting point & Ending point circles */}
                          <circle cx="0" cy={height - ((curve[0].equity - minEq) / range) * height} r="4" fill="#059669" />
                          <circle cx={width} cy={height - ((curve[curve.length - 1].equity - minEq) / range) * height} r="5" fill="#10b981" stroke="#ffffff" strokeWidth="1.5" />
                        </svg>
                      );
                    })()
                  ) : (
                    <div className="h-full flex items-center justify-center text-[#A8A29E] text-xs">
                      No trades triggered yet for this strategy.
                    </div>
                  )}
                </div>
              </div>

              {/* Day-by-Day Performance Breakdown for Last Week */}
              {currentSelectedStrategy.dailyBreakdown && currentSelectedStrategy.dailyBreakdown.length > 0 && (
                <div className="bg-[#FAF7F2] border border-[#E6DDCF] rounded-xl p-3 sm:p-4">
                  <div className="flex items-center justify-between mb-2.5">
                    <div className="flex items-center gap-2">
                      <Calendar className="w-4 h-4 text-[#B8860B]" />
                      <span className="text-xs sm:text-sm font-bold text-[#1C1917]">
                        Last Week Daily Performance Breakdown
                      </span>
                    </div>
                    <span className="text-[10px] font-mono text-[#78716C]">
                      {backtestResults.periodLabel || 'Last Week'}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
                    {currentSelectedStrategy.dailyBreakdown.map((day) => (
                      <div
                        key={day.date}
                        className="bg-white border border-[#E6DDCF] rounded-lg p-2.5 text-center shadow-2xs hover:border-[#D4AF37] transition-colors"
                      >
                        <div className="text-[11px] font-bold text-[#1C1917] font-mono">
                          {day.formattedDate}
                        </div>
                        <div className="text-[9px] text-[#78716C] font-mono mt-0.5">
                          {day.tradesCount} Trade{day.tradesCount !== 1 ? 's' : ''} ({day.wins}W / {day.losses}L)
                        </div>
                        <div className="mt-1.5 flex items-center justify-center">
                          <span
                            className={`text-xs font-black font-mono ${
                              day.pnlDollar > 0
                                ? 'text-emerald-700'
                                : day.pnlDollar < 0
                                ? 'text-rose-700'
                                : 'text-[#78716C]'
                            }`}
                          >
                            {day.pnlDollar > 0 ? `+$${day.pnlDollar.toFixed(1)}` : day.pnlDollar < 0 ? `-$${Math.abs(day.pnlDollar).toFixed(1)}` : '$0.00'}
                          </span>
                        </div>
                        <div className="mt-1">
                          <span
                            className={`text-[9px] px-1.5 py-0.5 rounded font-bold font-mono ${
                              day.winRatePct >= 60
                                ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                : day.winRatePct >= 40
                                ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                : 'bg-rose-50 text-rose-800 border border-rose-200'
                            }`}
                          >
                            {day.winRatePct}% Win Rate
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Trade-by-Trade Accuracy Log */}
              <div>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 mb-2.5">
                  <div className="flex items-center gap-2">
                    <Clock className="w-4 h-4 text-[#B8860B]" />
                    <h4 className="text-xs sm:text-sm font-bold text-[#1C1917]">
                      Historical Trade Accuracy Log ({filteredTrades.length} Trades)
                    </h4>
                  </div>

                  {/* Filter Trades: All / Wins / Losses */}
                  <div className="flex items-center bg-[#F5EFEB] rounded-lg p-1 border border-[#E6DDCF] text-xs self-start sm:self-auto">
                    <button
                      onClick={() => setTradeFilter('ALL')}
                      className={`px-2.5 py-1 rounded font-bold touch-manipulation min-h-[34px] transition-colors ${tradeFilter === 'ALL' ? 'bg-[#1C1917] text-white' : 'text-[#78716C] hover:text-[#1C1917]'}`}
                    >
                      All ({currentSelectedStrategy.totalTrades})
                    </button>
                    <button
                      onClick={() => setTradeFilter('WINS')}
                      className={`px-2.5 py-1 rounded font-bold touch-manipulation min-h-[34px] transition-colors ${tradeFilter === 'WINS' ? 'bg-emerald-600 text-white' : 'text-[#78716C] hover:text-[#1C1917]'}`}
                    >
                      Wins ({currentSelectedStrategy.winningTrades})
                    </button>
                    <button
                      onClick={() => setTradeFilter('LOSSES')}
                      className={`px-2.5 py-1 rounded font-bold touch-manipulation min-h-[34px] transition-colors ${tradeFilter === 'LOSSES' ? 'bg-rose-600 text-white' : 'text-[#78716C] hover:text-[#1C1917]'}`}
                    >
                      Losses ({currentSelectedStrategy.losingTrades})
                    </button>
                  </div>
                </div>

                {/* Click-to-Chart Instruction & Selection Banner */}
                <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-[#FFFDF7] border border-[#E6DDCF] text-xs font-mono">
                  <div className="flex items-center gap-2 text-[#845306]">
                    <Target className="w-4 h-4 text-amber-600 shrink-0" />
                    <span className="font-sans text-[11px] sm:text-xs">
                      <strong>Click any trade below</strong> to automatically update <strong>Entry</strong> &amp; <strong>Stop Loss</strong> and reflect it on the chart.
                      <span className="text-[#B8860B] ml-1">Amount is reset to <strong>0</strong> for historical trades, but preserved for running trades.</span>
                    </span>
                  </div>
                  {selectedTrade && (
                    <button
                      onClick={handleClearSelectedTrade}
                      className="ml-auto px-2 py-0.5 rounded bg-[#F5EFEB] hover:bg-[#EFE8DC] text-[#1C1917] text-[10px] font-bold border border-[#E6DDCF] flex items-center gap-1 transition-colors"
                    >
                      <X className="w-3 h-3" />
                      <span>Clear Selected Trade</span>
                    </button>
                  )}
                </div>

                {/* Active Running Trades (Live / Open Positions) */}
                {(runningPaperTrades.length > 0 || (currentSelectedStrategy?.trades && currentSelectedStrategy.trades.some(t => t.isRunning))) && (
                  <div className="space-y-2 mt-2">
                    <div className="flex items-center gap-1.5 text-xs font-mono text-emerald-700 font-bold">
                      <span className="w-2 h-2 rounded-full bg-emerald-600 animate-ping" />
                      <span>Active Running Trades ({runningPaperTrades.length + (currentSelectedStrategy?.trades.filter(t => t.isRunning).length || 0)})</span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {/* Live Paper Running Positions */}
                      {runningPaperTrades.map(pos => {
                        const isShort = pos.type === 'SHORT';
                        const isSelected = selectedTrade?.id === pos.id;
                        return (
                          <div
                            key={pos.id}
                            onClick={() => handleSelectTrade({
                              id: pos.id,
                              direction: pos.type,
                              entryPrice: pos.entryPrice,
                              stopLossPrice: pos.stopLossPrice,
                              targetPrice: pos.takeProfitPrice,
                              quantity: pos.quantity,
                              amount: pos.quantity,
                              isRunning: true,
                              pnlDollar: pos.unrealizedPnlDollars,
                              pnlPct: pos.unrealizedPnlPercent,
                            })}
                            className={`p-2.5 rounded-lg border cursor-pointer transition-all flex items-center justify-between gap-2 ${
                              isSelected
                                ? 'bg-emerald-50 border-emerald-500 ring-2 ring-emerald-500 shadow-xs'
                                : 'bg-[#FFFDF7] border-[#E6DDCF] hover:border-emerald-500/60'
                            }`}
                          >
                            <div>
                              <div className="flex items-center gap-1.5 font-mono text-xs">
                                <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-black text-[10px]">
                                  {pos.type}
                                </span>
                                <span className="font-bold text-[#1C1917]">XAUUSD</span>
                                <span className="text-[10px] text-emerald-700 font-bold">
                                  ● {pos.quantity} Oz (Running)
                                </span>
                              </div>
                              <div className="text-[11px] font-mono text-[#78716C] mt-1">
                                Entry: <strong className="text-[#1C1917]">${pos.entryPrice.toFixed(2)}</strong> | SL: <span className="text-rose-700">${(pos.stopLossPrice ?? (isShort ? pos.entryPrice + 8 : pos.entryPrice - 8)).toFixed(2)}</span>
                              </div>
                            </div>

                            <div className="text-right">
                              <span className={`text-xs font-black font-mono block ${pos.unrealizedPnlDollars >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                                {pos.unrealizedPnlDollars >= 0 ? `+$${pos.unrealizedPnlDollars.toFixed(2)}` : `-$${Math.abs(pos.unrealizedPnlDollars).toFixed(2)}`}
                              </span>
                              <span className="text-[10px] text-[#A8A29E] font-mono">
                                Click to reflect
                              </span>
                            </div>
                          </div>
                        );
                      })}

                      {/* Engine Running Trades */}
                      {currentSelectedStrategy?.trades.filter(t => t.isRunning).map(t => {
                        const isSelected = selectedTrade?.id === t.id;
                        return (
                          <div
                            key={`run-${t.id}`}
                            onClick={() => handleSelectTrade(t)}
                            className={`p-2.5 rounded-lg border cursor-pointer transition-all flex items-center justify-between gap-2 ${
                              isSelected
                                ? 'bg-emerald-50 border-emerald-500 ring-2 ring-emerald-500 shadow-xs'
                                : 'bg-[#FFFDF7] border-[#E6DDCF] hover:border-emerald-500/60'
                            }`}
                          >
                            <div>
                              <div className="flex items-center gap-1.5 font-mono text-xs">
                                <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-black text-[10px]">
                                  {t.direction}
                                </span>
                                <span className="font-bold text-[#1C1917]">XAUUSD</span>
                                <span className="text-[10px] text-emerald-700 font-bold">
                                  ● {t.quantity ?? 10} Oz (Running)
                                </span>
                              </div>
                              <div className="text-[11px] font-mono text-[#78716C] mt-1">
                                Entry: <strong className="text-[#1C1917]">${t.entryPrice.toFixed(2)}</strong> | SL: <span className="text-rose-700">${(t.stopLossPrice ?? (t.direction === 'SHORT' ? t.entryPrice + 8 : t.entryPrice - 8)).toFixed(2)}</span>
                              </div>
                            </div>

                            <div className="text-right">
                              <span className="text-xs font-black font-mono text-emerald-700 block">
                                RUNNING
                              </span>
                              <span className="text-[10px] text-[#A8A29E] font-mono">
                                Click to reflect
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Closed Gold Trade Log — separate from the stock Trade Journal in Positions & Exits */}
                {closedGoldTrades.length > 0 && (
                  <div className="space-y-2 mt-2">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5 text-xs font-mono text-[#1C1917] font-bold">
                        <Calendar className="w-3.5 h-3.5 text-[#B8860B]" />
                        <span>XAUUSD Closed Trade Log ({closedGoldTrades.length})</span>
                      </div>
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#FAF7F2] text-[#845306] border border-[#E6DDCF]">
                        5M Entry / 30M Trend
                      </span>
                    </div>

                    <div className="max-h-72 overflow-y-auto space-y-1.5 pr-1">
                      {closedGoldTrades.map(pos => {
                        const isWin = (pos.realizedPnlDollars ?? 0) >= 0;
                        return (
                          <div
                            key={pos.id}
                            className="p-2.5 rounded-lg border border-[#E6DDCF] bg-[#FFFDF7] flex items-center justify-between gap-2 shadow-2xs"
                          >
                            <div>
                              <div className="flex items-center gap-1.5 font-mono text-xs">
                                <span className={`px-1.5 py-0.5 rounded font-black text-[10px] ${
                                  pos.type === 'LONG' ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
                                }`}>
                                  {pos.type}
                                </span>
                                <span className="font-bold text-[#1C1917]">XAUUSD</span>
                                <span className="text-[10px] text-[#78716C]">{pos.quantity} Oz</span>
                              </div>
                              <div className="text-[11px] font-mono text-[#78716C] mt-1">
                                Entry: <strong className="text-[#1C1917]">${pos.entryPrice.toFixed(2)}</strong>
                                {pos.closePrice != null && <> {'->'} Exit: <strong className="text-[#1C1917]">${pos.closePrice.toFixed(2)}</strong></>}
                                <span className="text-[#A8A29E] ml-1.5">{pos.closeDate ? new Date(pos.closeDate).toLocaleDateString() : pos.entryDate}</span>
                              </div>
                            </div>
                            <div className="text-right">
                              <span className={`text-xs font-black font-mono block ${isWin ? 'text-emerald-700' : 'text-rose-700'}`}>
                                {isWin ? '+' : ''}{formatCurrency(pos.realizedPnlDollars ?? 0)}
                              </span>
                              <span className={`text-[10px] font-mono ${isWin ? 'text-emerald-700/80' : 'text-rose-700/80'}`}>
                                {(pos.realizedPnlPercent ?? 0).toFixed(2)}%
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Mobile Trade Cards (< md) */}
                <div className="md:hidden space-y-2 max-h-80 overflow-y-auto pr-1 mt-2">
                  {filteredTrades.length > 0 ? (
                    filteredTrades.map((t, idx) => {
                      const isSelected = selectedTrade?.id === t.id;
                      return (
                        <div
                          key={`mob-t-${t.id}`}
                          onClick={() => handleSelectTrade(t)}
                          className={`rounded-lg p-2.5 text-xs cursor-pointer transition-all ${
                            isSelected
                              ? 'bg-amber-50/80 border-2 border-[#D4AF37] ring-2 ring-[#D4AF37]/50 shadow-sm'
                              : 'bg-[#FFFDF7] border border-[#E6DDCF] hover:bg-[#FAF7F2]'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-[#78716C] text-[10px]">#{idx + 1}</span>
                              <span className={`px-1.5 py-0.2 rounded font-bold text-[10px] ${
                                t.direction === 'SHORT' ? 'bg-rose-100 text-rose-800' : 'bg-emerald-100 text-emerald-800'
                              }`}>
                                {t.direction}
                              </span>
                              <span className="font-mono text-[10px] text-[#78716C]">{new Date(t.entryTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                              {isSelected && (
                                <span className="px-1.5 py-0.2 rounded bg-gradient-to-r from-[#D4AF37] to-[#C59B27] text-[#1C1917] font-black text-[9px] uppercase shadow-2xs">
                                  Selected
                                </span>
                              )}
                            </div>
                            <span className={`px-2 py-0.5 rounded text-[10px] font-black ${
                              t.isWin ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-rose-50 text-rose-800 border border-rose-200'
                            }`}>
                              {t.isWin ? `+$${t.pnlDollar.toFixed(1)} (+${t.pnlPct.toFixed(1)}%)` : `-$${Math.abs(t.pnlDollar).toFixed(1)} (${t.pnlPct.toFixed(1)}%)`}
                            </span>
                          </div>
                          <div className="flex items-center justify-between text-[11px] font-mono text-[#1C1917] mt-1.5 pt-1.5 border-t border-[#E6DDCF]">
                            <span>Entry: <strong className="text-[#845306]">${t.entryPrice.toFixed(2)}</strong></span>
                            <span>Stop Loss: <strong className="text-rose-700">${(t.stopLossPrice ?? (t.direction === 'SHORT' ? t.entryPrice + 8 : t.entryPrice - 8)).toFixed(2)}</strong></span>
                          </div>
                          <div className="flex items-center justify-between text-[10px] font-mono text-[#78716C] mt-1">
                            <span>Out: ${t.exitPrice.toFixed(2)} ({t.holdingMinutes}m)</span>
                            <span className="text-[#845306] font-sans font-semibold">Amt: 0 oz (Reset)</span>
                          </div>
                        </div>
                      );
                    })
                  ) : (
                    <div className="p-4 text-center text-[#78716C] text-xs">No trades matching filter.</div>
                  )}
                </div>

                {/* Desktop Trades Table (>= md) */}
                <div className="hidden md:block overflow-x-auto border border-[#E6DDCF] rounded-xl max-h-80 overflow-y-auto mt-2">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-[#FAF7F2] z-10 border-b border-[#E6DDCF] text-[#78716C] uppercase font-mono text-[10px]">
                      <tr>
                        <th className="py-2.5 px-3">#</th>
                        <th className="py-2.5 px-3">Direction</th>
                        <th className="py-2.5 px-3">Entry Time</th>
                        <th className="py-2.5 px-3">Entry Price</th>
                        <th className="py-2.5 px-3">Stop Loss</th>
                        <th className="py-2.5 px-3">Target TP</th>
                        <th className="py-2.5 px-3">Exit Price</th>
                        <th className="py-2.5 px-3">Duration</th>
                        <th className="py-2.5 px-3">Exit Reason</th>
                        <th className="py-2.5 px-3 text-right">PnL ($)</th>
                        <th className="py-2.5 px-3 text-right">PnL (%)</th>
                        <th className="py-2.5 px-3 text-center">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E6DDCF] font-mono text-[11px]">
                      {filteredTrades.length > 0 ? (
                        filteredTrades.map((t, idx) => {
                          const isSelected = selectedTrade?.id === t.id;
                          const slVal = t.stopLossPrice ?? (t.direction === 'SHORT' ? t.entryPrice + 8 : t.entryPrice - 8);
                          const tpVal = t.targetPrice ?? (t.direction === 'SHORT' ? t.entryPrice - 16 : t.entryPrice + 16);
                          return (
                            <tr
                              key={t.id}
                              onClick={() => handleSelectTrade(t)}
                              title="Click to reflect on chart, update Entry & Stop Loss, and reset amount to 0"
                              className={`cursor-pointer transition-colors ${
                                isSelected
                                  ? 'bg-amber-50/80 text-[#1C1917] font-bold ring-1 ring-inset ring-[#D4AF37]'
                                  : 'hover:bg-[#FAF7F2]'
                              }`}
                            >
                              <td className="py-2 px-3 text-[#78716C]">
                                {isSelected ? '👉 ' : ''}{idx + 1}
                              </td>
                              <td className="py-2 px-3">
                                <span className={`px-1.5 py-0.5 rounded font-black text-[9px] ${
                                  t.direction === 'SHORT'
                                    ? 'bg-rose-100 text-rose-800 border border-rose-200'
                                    : 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                                }`}>
                                  {t.direction}
                                </span>
                              </td>
                              <td className="py-2 px-3 text-[#57534E]">{new Date(t.entryTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td>
                              <td className="py-2 px-3 text-[#845306] font-bold">${t.entryPrice.toFixed(2)}</td>
                              <td className="py-2 px-3 text-rose-700 font-semibold">${slVal.toFixed(2)}</td>
                              <td className="py-2 px-3 text-emerald-700 font-semibold">${tpVal.toFixed(2)}</td>
                              <td className="py-2 px-3 text-[#1C1917] font-bold">${t.exitPrice.toFixed(2)}</td>
                              <td className="py-2 px-3 text-[#78716C]">{t.holdingMinutes}m ({t.holdingBars} bars)</td>
                              <td className="py-2 px-3 text-[#57534E] font-sans text-xs">{t.exitReason}</td>
                              <td className={`py-2 px-3 text-right font-black ${t.isWin ? 'text-emerald-700' : 'text-rose-700'}`}>
                                {t.pnlDollar >= 0 ? `+$${t.pnlDollar.toFixed(2)}` : `-$${Math.abs(t.pnlDollar).toFixed(2)}`}
                              </td>
                              <td className={`py-2 px-3 text-right font-bold ${t.isWin ? 'text-emerald-700' : 'text-rose-700'}`}>
                                {t.pnlPct >= 0 ? `+${t.pnlPct.toFixed(2)}%` : `${t.pnlPct.toFixed(2)}%`}
                              </td>
                              <td className="py-2 px-3 text-center">
                                <span className={`px-2 py-0.5 rounded text-[10px] font-black ${
                                  t.isWin ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-rose-50 text-rose-800 border border-rose-200'
                                }`}>
                                  {t.isWin ? 'WIN' : 'LOSS'}
                                </span>
                              </td>
                            </tr>
                          );
                        })
                      ) : (
                        <tr>
                          <td colSpan={12} className="py-6 text-center text-[#78716C] font-sans text-xs">
                            No trades matching filter.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* 3. INTERACTIVE TRADINGVIEW CHART (SHOWN IN LIVE & SPLIT VIEWS) */}
      {/* ========================================================================= */}
      {(viewMode === 'live' || viewMode === 'split') && (
        <div className="space-y-3">
          {/* Long & Short Position Forecast Drawer Tool */}
          {showForecastTool && (
            <PositionForecastDrawer
              symbol="XAUUSD"
              currentPrice={currentSpotPrice ?? 2500}
              isGold={true}
              defaultStopLoss={customStopLossPrice ?? dynamicStopLoss}
              defaultTarget1={customTargetPrice ?? target1Price}
              defaultTarget2={target2Price}
              externalTrade={selectedTrade ? {
                direction: selectedTrade.direction,
                entryPrice: selectedTrade.entryPrice,
                stopLossPrice: selectedTrade.stopLossPrice,
                targetPrice: selectedTrade.targetPrice,
                quantity: selectedTrade.quantity,
                amount: selectedTrade.amount,
                isRunning: selectedTrade.isRunning,
                title: selectedTrade.id,
              } : null}
              onExecuteTrade={(trade) => {
                handleQuickTrade(
                  trade.direction === 'BUY' ? 'LONG' : 'SHORT',
                  trade.entryPrice,
                  trade.stopLossPrice,
                  trade.quantity
                );
              }}
              onClose={() => setShowForecastTool(false)}
            />
          )}

          <div className={`relative bg-white border border-[#E6DDCF] rounded-xl shadow-sm overflow-hidden ${
            isChartFullscreen ? 'fixed inset-0 z-50 rounded-none bg-white' : ''
          }`}>
            {/* Interactive On-Chart Trade Reflection & Levels Overlay HUD */}
            {selectedTrade && (
              <div className="bg-[#FFFDF7] border-b border-[#E6DDCF] p-2.5 sm:px-4 flex flex-wrap items-center justify-between gap-2 shadow-2xs">
                <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                  <span className={`px-2 py-0.5 rounded text-[10px] font-black uppercase flex items-center gap-1.5 shadow-2xs ${
                    selectedTrade.isRunning
                      ? 'bg-emerald-50 text-emerald-800 border border-emerald-300 animate-pulse'
                      : 'bg-amber-50 text-amber-900 border border-amber-300'
                  }`}>
                    <span className={`w-2 h-2 rounded-full ${selectedTrade.isRunning ? 'bg-emerald-600' : 'bg-amber-600'}`} />
                    {selectedTrade.isRunning ? 'Running Trade on Chart' : 'Selected Trade on Chart'}
                  </span>

                  <span className="font-bold text-white uppercase px-1.5 py-0.5 rounded bg-[#1C1917]">
                    {selectedTrade.direction}
                  </span>

                  {/* Entry Price Tag */}
                  <span className="text-cyan-800 bg-cyan-50 border border-cyan-200 px-2 py-0.5 rounded font-black flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-cyan-600" />
                    Entry: ${selectedTrade.entryPrice.toFixed(2)}
                  </span>

                  {/* Stop Loss Price Tag */}
                  <span className="text-rose-800 bg-rose-50 border border-rose-200 px-2 py-0.5 rounded font-black flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-rose-600" />
                    Stop Loss: ${(selectedTrade.stopLossPrice ?? customStopLossPrice ?? dynamicStopLoss).toFixed(2)}
                  </span>

                  {/* Target Price Tag */}
                  <span className="text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded font-black hidden sm:flex items-center gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-600" />
                    Target TP: ${(selectedTrade.targetPrice ?? customTargetPrice ?? target1Price).toFixed(2)}
                  </span>

                  {/* Amount Tag */}
                  <span className={`px-2 py-0.5 rounded font-black text-[11px] ${
                    tradeAmount > 0
                      ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                      : 'bg-[#FDF4DC] text-[#845306] border border-[#F3DA90]'
                  }`}>
                    Amount: {tradeAmount} Oz {tradeAmount === 0 ? '(Reset to 0 for historical trade)' : '(Active Running Position)'}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 ml-auto">
                  <button
                    onClick={() => setShowForecastTool(!showForecastTool)}
                    className="px-2.5 py-1 rounded bg-[#F5EFEB] hover:bg-[#EFE8DC] text-[#1C1917] text-[11px] font-bold border border-[#E6DDCF] flex items-center gap-1 transition-colors"
                  >
                    <Target className="w-3 h-3 text-[#B8860B]" />
                    <span>{showForecastTool ? 'Hide Forecast Tool' : 'Forecast Tool'}</span>
                  </button>
                  <button
                    onClick={handleClearSelectedTrade}
                    className="px-2 py-1 rounded bg-[#F5EFEB] hover:bg-[#EFE8DC] text-[#57534E] hover:text-[#1C1917] text-[11px] font-mono border border-[#E6DDCF] flex items-center gap-1 transition-colors"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Snap Live Spot (${(currentSpotPrice ?? 0).toFixed(2)})</span>
                  </button>
                </div>
              </div>
            )}

            {/* Visual Floating On-Chart Price Tag Overlay */}
            {selectedTrade && (
              <div className="pointer-events-none absolute right-4 top-16 z-20 hidden sm:flex flex-col items-end gap-1 font-mono text-[10px]">
                <div className="bg-white/95 text-cyan-800 border border-cyan-400 px-2 py-0.5 rounded shadow-md flex items-center gap-1.5 backdrop-blur font-black">
                  <span className="w-1.5 h-1.5 bg-cyan-600 rotate-45" />
                  <span>CHART ENTRY: ${selectedTrade.entryPrice.toFixed(2)}</span>
                </div>
                <div className="bg-white/95 text-rose-800 border border-rose-400 px-2 py-0.5 rounded shadow-md flex items-center gap-1.5 backdrop-blur font-black">
                  <span className="w-1.5 h-1.5 rounded-full bg-rose-600" />
                  <span>CHART STOP LOSS: ${(selectedTrade.stopLossPrice ?? customStopLossPrice ?? dynamicStopLoss).toFixed(2)}</span>
                </div>
                <div className="bg-white/95 text-emerald-800 border border-emerald-400 px-2 py-0.5 rounded shadow-md flex items-center gap-1.5 backdrop-blur font-black">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-600" />
                  <span>CHART TARGET: ${(selectedTrade.targetPrice ?? customTargetPrice ?? target1Price).toFixed(2)}</span>
                </div>
                <div className="bg-white/95 text-[#57534E] border border-[#E6DDCF] px-2 py-0.5 rounded shadow backdrop-blur font-sans text-[9px]">
                  Amount: <strong className={tradeAmount > 0 ? "text-emerald-700" : "text-[#B8860B]"}>{tradeAmount} oz</strong> ({tradeAmount === 0 ? "Reset to 0" : "Running Trade"})
                </div>
              </div>
            )}

            {/* Chart Header Bar with Layout Switcher, Timeframe, Forecast & Drawing Tools */}
            <div className="p-2.5 sm:p-4 bg-[#FAF7F2] border-b border-[#E6DDCF] flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                <span className="font-black text-xs sm:text-sm text-[#1C1917] tracking-wide flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
                  Live Gold Chart
                </span>
                <span className="text-[11px] sm:text-xs text-[#78716C] font-mono">
                  OANDA:XAUUSD
                </span>
                <span className="text-xs font-mono font-bold text-[#845306] bg-[#FDF4DC] px-2 py-0.5 rounded border border-[#F3DA90]">
                  ${(currentSpotPrice ?? 0).toFixed(2)}
                </span>
              </div>

              {/* Layout controls & Tools Toolbar */}
              <div className="flex flex-wrap items-center gap-2">
                {/* 2-Split Layout Setup Switcher */}
                <div className="bg-[#F5EFEB] rounded-lg p-0.5 border border-[#E6DDCF] flex items-center text-xs font-mono">
                  <button
                    onClick={() => setChartLayout('single')}
                    title="Single Full View"
                    className={`px-2 py-1 rounded text-[11px] font-bold transition-all flex items-center gap-1 ${
                      chartLayout === 'single'
                        ? 'bg-gradient-to-r from-[#D4AF37] to-[#C59B27] text-[#1C1917] shadow-2xs'
                        : 'text-[#78716C] hover:text-[#1C1917]'
                    }`}
                  >
                    <Square className="w-3 h-3" />
                    <span>1x Single</span>
                  </button>
                  <button
                    onClick={() => setChartLayout('split-vertical')}
                    title={`2-Split Vertical Layout (${trendTimeframe} Trend Top / 5M Entry Bottom)`}
                    className={`px-2 py-1 rounded text-[11px] font-bold transition-all flex items-center gap-1 ${
                      chartLayout === 'split-vertical'
                        ? 'bg-gradient-to-r from-[#D4AF37] to-[#C59B27] text-[#1C1917] shadow-2xs'
                        : 'text-[#78716C] hover:text-[#1C1917]'
                    }`}
                  >
                    <Rows className="w-3 h-3" />
                    <span>2 Split Vertical</span>
                  </button>
                  <button
                    onClick={() => setChartLayout('split-horizontal')}
                    title="2-Split Columns Layout (Side-by-Side)"
                    className={`px-2 py-1 rounded text-[11px] font-bold transition-all flex items-center gap-1 hidden sm:flex ${
                      chartLayout === 'split-horizontal'
                        ? 'bg-gradient-to-r from-[#D4AF37] to-[#C59B27] text-[#1C1917] shadow-2xs'
                        : 'text-[#78716C] hover:text-[#1C1917]'
                    }`}
                  >
                    <Columns className="w-3 h-3" />
                    <span>2 Split Columns</span>
                  </button>
                </div>

                {/* Long/Short Position Forecast Drawer Toggle */}
                <button
                  onClick={() => setShowForecastTool(!showForecastTool)}
                  title="Open Long & Short Position Forecast Planner and Risk/Reward Box"
                  className={`px-3 py-1 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 shadow-xs ${
                    showForecastTool
                      ? 'bg-gradient-to-r from-[#D4AF37] to-[#C59B27] text-[#1C1917] font-black'
                      : 'bg-[#F5EFEB] text-[#1C1917] border border-[#E6DDCF] hover:bg-[#EFE8DC]'
                  }`}
                >
                  <Target className="w-3.5 h-3.5 text-[#B8860B]" />
                  <span>Forecast Tool</span>
                </button>

                {/* Chart Engine Switcher */}
                <div className="flex items-center gap-0.5 bg-[#F5EFEB] rounded-lg p-0.5 border border-[#E6DDCF]">
                  <button
                    onClick={() => setChartEngine('native')}
                    className={`px-2 py-1 rounded text-[11px] font-mono font-bold transition-all ${
                      chartEngine === 'native'
                        ? 'bg-gradient-to-r from-[#D4AF37] to-[#C59B27] text-[#1C1917] shadow-2xs'
                        : 'text-[#78716C] hover:text-[#1C1917]'
                    }`}
                  >
                    Strategy Chart
                  </button>
                  <button
                    onClick={() => setChartEngine('tradingview')}
                    className={`px-2 py-1 rounded text-[11px] font-mono font-bold transition-all ${
                      chartEngine === 'tradingview'
                        ? 'bg-[#1C1917] text-white shadow-2xs'
                        : 'text-[#78716C] hover:text-[#1C1917]'
                    }`}
                  >
                    TradingView
                  </button>
                </div>

                {/* Native TradingView Drawing Tools Toolbar Toggle */}
                {chartEngine === 'tradingview' && (
                  <button
                    onClick={() => setShowDrawingTools(!showDrawingTools)}
                    title="Toggle TradingView's left drawing toolbar (includes native Long Position and Short Position tools, Fibonacci, Trendlines)"
                    className={`px-2.5 py-1 rounded-lg text-xs font-mono transition-colors flex items-center gap-1.5 ${
                      showDrawingTools
                        ? 'bg-amber-100 border border-amber-300 text-[#845306] font-bold'
                        : 'bg-[#F5EFEB] border border-[#E6DDCF] text-[#78716C] hover:text-[#1C1917]'
                    }`}
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    <span>Drawing Bar: {showDrawingTools ? 'ON' : 'OFF'}</span>
                  </button>
                )}

                {/* Quick Single-Chart Interval Selector (shown when in single view) */}
                {chartLayout === 'single' && (
                  <div className="flex items-center gap-0.5 bg-[#F5EFEB] rounded-lg p-0.5 border border-[#E6DDCF]">
                    {[
                      { val: '1', label: '1m' },
                      { val: '5', label: '5m' },
                      { val: '15', label: '15m' },
                      { val: '30', label: '30m' },
                      { val: '60', label: '1h' },
                      { val: '240', label: '4h' },
                      { val: 'D', label: '1D' },
                    ].map(({ val, label }) => (
                      <button
                        key={val}
                        onClick={() => setChartInterval(val)}
                        className={`px-2 py-1 rounded text-[11px] font-mono font-bold transition-all touch-manipulation min-h-[32px] ${
                          chartInterval === val
                            ? 'bg-gradient-to-r from-[#D4AF37] to-[#C59B27] text-[#1C1917] shadow-2xs'
                            : 'text-[#78716C] hover:text-[#1C1917]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}

                {/* Fullscreen Button */}
                <button
                  onClick={() => setIsChartFullscreen(!isChartFullscreen)}
                  className="p-1.5 rounded-lg bg-[#F5EFEB] border border-[#E6DDCF] text-[#57534E] hover:text-[#1C1917] transition-colors touch-manipulation min-h-[34px] min-w-[34px] flex items-center justify-center"
                  title={isChartFullscreen ? 'Exit Fullscreen' : 'Expand Chart to Full Screen'}
                >
                  {isChartFullscreen ? <Minimize2 className="w-4 h-4 text-amber-600" /> : <Maximize2 className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {/* Chart Widget Layouts */}
            {chartLayout === 'single' && (
              <div className={`${isChartFullscreen ? 'h-[calc(100vh-50px)]' : 'h-[420px] sm:h-[520px] md:h-[650px]'} w-full bg-[#0B0E14]`}>
                {chartEngine === 'native' ? (
                  <StrategyChartWidget
                    symbol="XAUUSD"
                    interval={chartInterval}
                    candles={
                      chartInterval === '1'
                        ? candles1m
                        : chartInterval === '5'
                        ? candles5m
                        : chartInterval === '15'
                        ? candles15m
                        : chartInterval === '30'
                        ? candles30m
                        : chartInterval === '60'
                        ? candles1h
                        : chartInterval === 'D'
                        ? candles1d
                        : undefined
                    }
                    positions={openPositions}
                    height="100%"
                  />
                ) : (
                  <TradingViewWidget
                    key={`xauusd_single_${chartInterval}`}
                    symbol="OANDA:XAUUSD"
                    interval={chartInterval}
                    theme="dark"
                    hideSideToolbar={!showDrawingTools}
                    studies={DEFAULT_STRATEGY_STUDIES}
                    containerId="xauusd_tradingview_widget"
                    height="100%"
                  />
                )}
              </div>
            )}

            {/* 2-Split Vertical Layout: Stacked Top (30M Reference Trend) & Bottom (1M Scalp Trigger/Entry) */}
            {chartLayout === 'split-vertical' && (
              <div className="w-full space-y-3 p-3 bg-[#FAF7F2]">
                {/* Top Pane: 30M Reference Trend */}
                <div className="border border-[#E6DDCF] rounded-xl overflow-hidden bg-white shadow-sm">
                  <div className="p-2 bg-[#FAF7F2] border-b border-[#E6DDCF] flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded bg-amber-100 text-[#845306] font-mono text-[10px] font-bold border border-amber-300">
                        PANE 1 (REFERENCE)
                      </span>
                      <span className="font-mono font-bold text-[#1C1917] text-xs">
                        XAUUSD {chartIntervalTop === '30' ? '30M' : chartIntervalTop === '15' ? '15M' : `${chartIntervalTop}m`} Reference Trend • EMA 20/50 &amp; Ichimoku
                      </span>
                    </div>
                    <div className="flex items-center gap-1 bg-[#F5EFEB] p-0.5 rounded border border-[#E6DDCF] font-mono text-xs">
                      {[
                        { val: '5', label: '5m' },
                        { val: '15', label: '15m' },
                        { val: '30', label: '30m' },
                        { val: '60', label: '1h' },
                        { val: '240', label: '4h' },
                        { val: 'D', label: '1D' },
                      ].map(({ val, label }) => (
                        <button
                          key={val}
                          onClick={() => setChartIntervalTop(val)}
                          className={`px-2 py-0.5 rounded text-[10px] font-bold transition-all ${
                            chartIntervalTop === val
                              ? 'bg-gradient-to-r from-[#D4AF37] to-[#C59B27] text-[#1C1917] shadow-2xs'
                              : 'text-[#78716C] hover:text-[#1C1917]'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                  {chartEngine === 'native' ? (
                    <StrategyChartWidget
                      symbol="XAUUSD"
                      interval={chartIntervalTop}
                      positions={openPositions}
                      containerHeight="500px"
                    />
                  ) : (
                    <TradingViewWidget
                      key={`xauusd_chart_top_${chartIntervalTop}`}
                      symbol="OANDA:XAUUSD"
                      interval={chartIntervalTop}
                      theme="dark"
                      hideSideToolbar={!showDrawingTools}
                      studies={DEFAULT_STRATEGY_STUDIES}
                      containerId="xauusd_chart_top"
                      containerHeight="500px"
                    />
                  )}
                </div>

                {/* Bottom Pane: 1M Scalp Trigger & Execution */}
                <div className="border border-[#E6DDCF] rounded-xl overflow-hidden bg-white shadow-sm">
                  <div className="p-2 bg-[#FAF7F2] border-b border-[#E6DDCF] flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded bg-cyan-100 text-cyan-800 font-mono text-[10px] font-bold border border-cyan-300">
                        PANE 2 (ENTRY)
                      </span>
                      <span className="font-mono font-bold text-[#1C1917] text-xs">
                        XAUUSD {chartIntervalBottom === '1' ? '1M' : `${chartIntervalBottom}M`} Entry, TK Cross &amp; Execution
                      </span>
                    </div>
                    <div className="flex items-center gap-1 bg-[#F5EFEB] p-0.5 rounded border border-[#E6DDCF] font-mono text-xs">
                      {[
                        { val: '1', label: '1m' },
                        { val: '3', label: '3m' },
                        { val: '5', label: '5m' },
                        { val: '15', label: '15m' },
                        { val: '30', label: '30m' },
                        { val: '60', label: '1h' },
                      ].map(({ val, label }) => (
                        <button
                          key={val}
                          onClick={() => setChartIntervalBottom(val)}
                          className={`px-2 py-0.5 rounded text-[10px] font-bold transition-all ${
                            chartIntervalBottom === val
                              ? 'bg-gradient-to-r from-[#D4AF37] to-[#C59B27] text-[#1C1917] shadow-2xs'
                              : 'text-[#78716C] hover:text-[#1C1917]'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                  {chartEngine === 'native' ? (
                    <StrategyChartWidget
                      symbol="XAUUSD"
                      interval={chartIntervalBottom}
                      positions={openPositions}
                      containerHeight="500px"
                    />
                  ) : (
                    <TradingViewWidget
                      key={`xauusd_chart_bottom_${chartIntervalBottom}`}
                      symbol="OANDA:XAUUSD"
                      interval={chartIntervalBottom}
                      theme="dark"
                      hideSideToolbar={!showDrawingTools}
                      studies={DEFAULT_STRATEGY_STUDIES}
                      containerId="xauusd_chart_bottom"
                      containerHeight="500px"
                    />
                  )}
                </div>
              </div>
            )}

            {/* 2-Split Columns Layout: Side-by-Side (30M Left, 1M Right) */}
            {chartLayout === 'split-horizontal' && (
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-3 p-3 bg-[#FAF7F2]">
                {/* Left Column Pane: 30M Reference Trend */}
                <div className="border border-[#E6DDCF] rounded-xl overflow-hidden bg-white shadow-sm">
                  <div className="p-2 bg-[#FAF7F2] border-b border-[#E6DDCF] flex items-center justify-between gap-2">
                    <span className="font-mono font-bold text-[#845306] text-xs">{trendTimeframe} Reference Trend</span>
                    <div className="flex items-center gap-1 bg-[#F5EFEB] p-0.5 rounded border border-[#E6DDCF] font-mono text-xs">
                      {['5', '15', '30', '60', '240'].map(interval => (
                        <button
                          key={interval}
                          onClick={() => setChartIntervalTop(interval)}
                          className={`px-2 py-0.5 rounded text-[10px] font-bold transition-all ${
                            chartIntervalTop === interval
                              ? 'bg-gradient-to-r from-[#D4AF37] to-[#C59B27] text-[#1C1917] shadow-2xs'
                              : 'text-[#78716C] hover:text-[#1C1917]'
                          }`}
                        >
                          {interval}m
                        </button>
                      ))}
                    </div>
                  </div>
                  {chartEngine === 'native' ? (
                    <StrategyChartWidget
                      symbol="XAUUSD"
                      interval={chartIntervalTop}
                      positions={openPositions}
                      containerHeight="640px"
                    />
                  ) : (
                    <TradingViewWidget
                      key={`xauusd_chart_col_left_${chartIntervalTop}`}
                      symbol="OANDA:XAUUSD"
                      interval={chartIntervalTop}
                      theme="dark"
                      hideSideToolbar={!showDrawingTools}
                      studies={DEFAULT_STRATEGY_STUDIES}
                      containerId="xauusd_chart_col_left"
                      containerHeight="640px"
                    />
                  )}
                </div>

                {/* Right Column Pane: 1M Execution */}
                <div className="border border-[#E6DDCF] rounded-xl overflow-hidden bg-white shadow-sm">
                  <div className="p-2 bg-[#FAF7F2] border-b border-[#E6DDCF] flex items-center justify-between gap-2">
                    <span className="font-mono font-bold text-cyan-800 text-xs">1M Scalp Execution</span>
                    <div className="flex items-center gap-1 bg-[#F5EFEB] p-0.5 rounded border border-[#E6DDCF] font-mono text-xs">
                      {['1', '3', '5', '15', '60'].map(interval => (
                        <button
                          key={interval}
                          onClick={() => setChartIntervalBottom(interval)}
                          className={`px-2 py-0.5 rounded text-[10px] font-bold transition-all ${
                            chartIntervalBottom === interval
                              ? 'bg-gradient-to-r from-[#D4AF37] to-[#C59B27] text-[#1C1917] shadow-2xs'
                              : 'text-[#78716C] hover:text-[#1C1917]'
                          }`}
                        >
                          {interval}m
                        </button>
                      ))}
                    </div>
                  </div>
                  {chartEngine === 'native' ? (
                    <StrategyChartWidget
                      symbol="XAUUSD"
                      interval={chartIntervalBottom}
                      positions={openPositions}
                      containerHeight="640px"
                    />
                  ) : (
                    <TradingViewWidget
                      key={`xauusd_chart_col_right_${chartIntervalBottom}`}
                      symbol="OANDA:XAUUSD"
                      interval={chartIntervalBottom}
                      theme="dark"
                      hideSideToolbar={!showDrawingTools}
                      studies={DEFAULT_STRATEGY_STUDIES}
                      containerId="xauusd_chart_col_right"
                      containerHeight="640px"
                    />
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* 4. MOBILE STICKY QUICK TRADE EXECUTION BAR (VISIBLE ONLY ON MOBILE < sm) */}
      {/* ========================================================================= */}
      <div className="sm:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 border-t border-[#E6DDCF] px-3 py-2.5 backdrop-blur shadow-xl flex items-center justify-between gap-2.5">
        <div className="flex flex-col">
          <span className="text-[9px] text-[#78716C] font-mono">
            {selectedTrade ? `${selectedTrade.direction} (Reflected)` : 'XAUUSD Spot'}
          </span>
          <span className="text-sm font-black text-[#1C1917] font-mono leading-none">
            ${(customEntryPrice ?? currentSpotPrice ?? 0).toFixed(2)}
          </span>
          <span className="text-[9px] text-rose-700 font-semibold font-mono">
            SL: ${(customStopLossPrice ?? dynamicStopLoss ?? 0).toFixed(2)}
            <span className="text-[#78716C] ml-1">| {tradeAmount} oz</span>
          </span>
        </div>

        <div className="flex items-center gap-1.5 flex-1 justify-end max-w-[240px]">
          <button
            onClick={() => handleQuickTrade('LONG')}
            className="flex-1 py-2.5 px-2.5 bg-emerald-600 active:bg-emerald-700 text-white rounded-lg text-xs font-black shadow-md flex items-center justify-center gap-1 touch-manipulation min-h-[44px]"
          >
            <ArrowUpRight className="w-4 h-4" />
            <span>Buy Long</span>
          </button>
          <button
            onClick={() => handleQuickTrade('SHORT')}
            className="flex-1 py-2.5 px-2.5 bg-rose-600 active:bg-rose-700 text-white rounded-lg text-xs font-black shadow-md flex items-center justify-center gap-1 touch-manipulation min-h-[44px]"
          >
            <ArrowDownRight className="w-4 h-4" />
            <span>Sell Short</span>
          </button>
        </div>
      </div>
    </div>
  );
};
