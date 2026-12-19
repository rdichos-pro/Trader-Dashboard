import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Award,
  Bell,
  BellRing,
  BookOpen,
  CheckCircle2,
  Cloud,
  Eye,
  Plus,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  TrendingDown,
  TrendingUp,
  Volume2,
  X,
  Zap,
} from 'lucide-react';
import { evaluateConfluenceDetails } from '../services/signalEngine';
import { marketDataService } from '../services/marketDataService';
import { SignalAccuracyStats, SignalAlert, SignalRuleConfig, TickerQuote } from '../types/trading';
import { formatCurrency } from '../utils/formatters';
import { getStrategyResolution, getStrategyTimeframeLabel } from '../utils/indicators';
import {
  getNotificationPermission,
  playSignalChime,
  requestBrowserNotificationPermission,
  sendSystemNotification,
} from '../utils/browserNotifications';

interface EntrySignalsTabProps {
  rules: SignalRuleConfig[];
  onUpdateRules: (newRules: SignalRuleConfig[]) => void;
  alerts: SignalAlert[];
  xauusdSignals: any[];
  onDismissAlert: (id: string) => void;
  accuracyStats: SignalAccuracyStats[];
  maxAlertsPerSession: number;
  onUpdateMaxAlerts: (cap: number) => void;
  onSelectTicker: (symbol: string) => void;
  onOpenNewPositionWithTicker: (symbol: string, currentPrice: number, stopLossPrice?: number) => void;
  onNavigateToTab: (tab: string) => void;
  universe?: TickerQuote[];
}

const formatCompactVol = (val: number): string => {
  if (!Number.isFinite(val) || val <= 0) return '0';
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(2)}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1)}K`;
  return val.toFixed(0);
};

export const EntrySignalsTab: React.FC<EntrySignalsTabProps> = ({
  rules,
  onUpdateRules,
  alerts,
  onDismissAlert,
  accuracyStats,
  maxAlertsPerSession,
  onUpdateMaxAlerts,
  onSelectTicker,
  onOpenNewPositionWithTicker,
  onNavigateToTab,
  universe,
}) => {
  const [activeSubTab, setActiveSubTab] = useState<'confluence' | 'feed' | 'rules' | 'accuracy'>('confluence');
  const [directionFilter, setDirectionFilter] = useState<'ALL' | 'ENTRY' | 'ALMOST_BUY' | 'EXIT' | 'ALMOST_EXIT'>('ALL');
  const [notifPermission, setNotifPermission] = useState<string>(getNotificationPermission());
  const [testedNotif, setTestedNotif] = useState(false);

  const [liveQuotes, setLiveQuotes] = useState<TickerQuote[]>(() => {
    if (universe && universe.length > 0) return universe;
    return marketDataService.getAllQuotes();
  });
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [candlesVersion, setCandlesVersion] = useState<number>(0);

  useEffect(() => {
    if (universe && universe.length > 0) {
      setLiveQuotes([...universe]);
    }
  }, [universe]);

  useEffect(() => {
    const unsub = marketDataService.subscribe(quotes => {
      setLiveQuotes([...quotes]);
      setCandlesVersion(v => v + 1);
    });
    return unsub;
  }, []);

  const handleSyncLiveCandles = async () => {
    setIsSyncing(true);
    try {
      const symbols = liveQuotes.map(q => q.symbol);
      await marketDataService.fetchWatchlistHybridData(symbols);
      setCandlesVersion(v => v + 1);
    } catch (err) {
      console.warn('Error syncing live strategy candles:', err);
    } finally {
      setIsSyncing(false);
    }
  };

  useEffect(() => {
    handleSyncLiveCandles();
  }, []);

  useEffect(() => {
    setNotifPermission(getNotificationPermission());
  }, []);

  const handleRequestPermission = async () => {
    const res = await requestBrowserNotificationPermission();
    setNotifPermission(res);
    if (res === 'granted') {
      sendSystemNotification('Signal Engine: Notifications Enabled', {
        body: 'Alerts active for Ichimoku (9,26,52,26) + BB (20,2) + Vol MA(20) on 15M (XAUUSD) and 1-HR (Stocks).',
        direction: 'BULLISH',
        playSound: true,
      });
      setTestedNotif(true);
      setTimeout(() => setTestedNotif(false), 4000);
    }
  };

  const handleTestAlert = () => {
    playSignalChime('BULLISH');
    sendSystemNotification('TEST: BUY Signal (XAUUSD 15M)', {
      body: 'Bar touched Upper BB, Ichimoku Tenkan & Kijun above Mid BB, Green Vol > MA(20). SL monitors Red Vol outlier > MA(20).',
      direction: 'BULLISH',
      playSound: false,
    });
    setTestedNotif(true);
    setTimeout(() => setTestedNotif(false), 3000);
  };

  const masterRule =
    rules.find(r => r.id.startsWith('rule-ichimoku-bb-vol')) ||
    rules.find(r => r.category === 'ichimoku_confluence') ||
    rules[0];

  const updateRuleParam = (paramKey: string, value: number) => {
    const updated = rules.map(r => {
      if (r.category === 'ichimoku_confluence' || r.id.startsWith('rule-ichimoku-bb-vol')) {
        return {
          ...r,
          params: {
            ...r.params,
            [paramKey]: value,
          },
        };
      }
      return r;
    });
    onUpdateRules(updated);
  };

  // Evaluate each symbol on its exact strategy timeframe: 15M for XAUUSD/GOLD, 1-HR for Stocks
  const confluenceTableData = useMemo(() => {
    return liveQuotes.map(q => {
      const resolution = getStrategyResolution(q.symbol);
      const candles =
        marketDataService.getCachedCandles(q.symbol, resolution) ||
        marketDataService.getCachedCandles(q.symbol, '60') ||
        marketDataService.getCachedCandles(q.symbol) ||
        [];
      const evaluation = evaluateConfluenceDetails(q.symbol, candles, masterRule?.params);
      return {
        quote: q,
        resolution,
        tfLabel: getStrategyTimeframeLabel(q.symbol),
        evaluation,
      };
    });
  }, [liveQuotes, masterRule, candlesVersion]);

  const filteredData = useMemo(() => {
    if (directionFilter === 'ENTRY') {
      return confluenceTableData.filter(d => d.evaluation.isMasterEntryTriggered);
    }
    if (directionFilter === 'ALMOST_BUY') {
      return confluenceTableData.filter(d => d.evaluation.isAlmostBuy);
    }
    if (directionFilter === 'EXIT') {
      return confluenceTableData.filter(d => d.evaluation.isMasterExitTriggered);
    }
    if (directionFilter === 'ALMOST_EXIT') {
      return confluenceTableData.filter(d => d.evaluation.isAlmostExit);
    }
    return confluenceTableData;
  }, [confluenceTableData, directionFilter]);

  const totalBuySignals = confluenceTableData.filter(d => d.evaluation.isMasterEntryTriggered).length;
  const totalAlmostBuySignals = confluenceTableData.filter(d => d.evaluation.isAlmostBuy).length;
  const totalSellSignals = confluenceTableData.filter(d => d.evaluation.isMasterExitTriggered).length;
  const totalAlmostSellSignals = confluenceTableData.filter(d => d.evaluation.isAlmostExit).length;

  return (
    <div className="space-y-4">
      {/* Top Overview & Sub-tab navigation */}
      <div className="bg-white p-4 rounded-xl border border-[#E6DDCF] flex flex-col lg:flex-row lg:items-center justify-between gap-3 shadow-xs">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Cloud className="w-5 h-5 text-amber-600" />
            <h2 className="text-base font-bold text-[#1C1917] tracking-tight">Ichimoku + BB + Volume Signal Engine</h2>
            <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-[#FDF4DC] text-[#845306] border border-[#F3DA90]">
              XAUUSD: 15M • STOCKS: 1-HR
            </span>
          </div>
          <p className="text-xs text-[#57534E] mt-0.5">
            Ichimoku (9,26,52,26) • Bollinger Bands (20,2) • Volume MA (20). Signals trigger strictly on completed closed bars with opposite-color outlier volume Stop Loss.
          </p>
        </div>

        {/* Action Controls & Sub Navigation */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 bg-[#FAF7F2] px-2.5 py-1.5 rounded-lg border border-[#E6DDCF] text-xs">
            {notifPermission === 'granted' ? (
              <span className="flex items-center gap-1 text-emerald-700 font-medium">
                <BellRing className="w-3.5 h-3.5 text-emerald-600" />
                <span className="hidden sm:inline font-bold">Alerts Active</span>
              </span>
            ) : (
              <button
                onClick={handleRequestPermission}
                className="flex items-center gap-1 text-[#57534E] hover:text-[#1C1917] font-semibold"
                title="Enable browser system notifications"
              >
                <Bell className="w-3.5 h-3.5 text-amber-600" />
                Enable Alerts
              </button>
            )}
            <button
              onClick={handleTestAlert}
              className="ml-1 px-1.5 py-0.5 rounded bg-white hover:bg-[#F5EFEB] text-[#845306] hover:text-[#59410E] text-[10px] font-mono border border-[#E6DDCF] font-bold"
              title="Test notification and audio chime"
            >
              {testedNotif ? 'Pinged' : 'Test Ping'}
            </button>
          </div>

          <div className="bg-[#FAF7F2] p-1 rounded-lg border border-[#E6DDCF] flex items-center text-xs flex-wrap">
            <button
              id="subtab-confluence-scanner"
              onClick={() => setActiveSubTab('confluence')}
              className={`px-3 py-1.5 rounded-md font-medium transition-colors flex items-center gap-1.5 ${
                activeSubTab === 'confluence'
                  ? 'bg-[#1C1917] text-white font-bold shadow-xs'
                  : 'text-[#57534E] hover:text-[#1C1917]'
              }`}
            >
              <Zap className="w-3.5 h-3.5 text-amber-400" />
              Live Scanner
            </button>
            <button
              id="subtab-signal-feed"
              onClick={() => setActiveSubTab('feed')}
              className={`px-3 py-1.5 rounded-md font-medium transition-colors flex items-center gap-1.5 ${
                activeSubTab === 'feed'
                  ? 'bg-[#1C1917] text-white font-bold shadow-xs'
                  : 'text-[#57534E] hover:text-[#1C1917]'
              }`}
            >
              <Bell className="w-3.5 h-3.5" />
              Active Alerts ({alerts.length})
            </button>
            <button
              id="subtab-rule-builder"
              onClick={() => setActiveSubTab('rules')}
              className={`px-3 py-1.5 rounded-md font-medium transition-colors flex items-center gap-1.5 ${
                activeSubTab === 'rules'
                  ? 'bg-[#1C1917] text-white font-bold shadow-xs'
                  : 'text-[#57534E] hover:text-[#1C1917]'
              }`}
            >
              <Sliders className="w-3.5 h-3.5" />
              Parameters
            </button>
            <button
              id="subtab-signal-accuracy"
              onClick={() => setActiveSubTab('accuracy')}
              className={`px-3 py-1.5 rounded-md font-medium transition-colors flex items-center gap-1.5 ${
                activeSubTab === 'accuracy'
                  ? 'bg-[#1C1917] text-white font-bold shadow-xs'
                  : 'text-[#57534E] hover:text-[#1C1917]'
              }`}
            >
              <Award className="w-3.5 h-3.5" />
              Accuracy
            </button>
            <button
              id="subtab-goto-daily-log"
              onClick={() => onNavigateToTab('daily-log')}
              className="px-3 py-1.5 rounded-md font-semibold text-[#57534E] hover:text-[#1C1917] bg-white hover:bg-[#F5EFEB] border border-[#E6DDCF] flex items-center gap-1.5 transition-colors"
              title="View the Daily Log spreadsheet"
            >
              <BookOpen className="w-3.5 h-3.5 text-amber-600" />
              <span>Daily Log</span>
            </button>
          </div>
        </div>
      </div>

      {/* SUB-VIEW 1: Live Strategy Scanner Dashboard */}
      {activeSubTab === 'confluence' && (
        <div className="space-y-4">
          {/* BUY & SELL Rule Formula Cards */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* BUY Rules */}
            <div className="bg-[#FFFDF7] p-4 rounded-xl border border-[#E6DDCF] hover:border-emerald-500/40 space-y-3 shadow-xs transition-colors">
              <div className="flex items-center justify-between border-b border-[#E6DDCF] pb-2.5">
                <div className="flex items-center gap-2.5">
                  <div className="w-7 h-7 rounded-md bg-emerald-100 border border-emerald-300 flex items-center justify-center text-emerald-800">
                    <TrendingUp className="w-4 h-4 text-emerald-700" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-[#1C1917]">BUY Entry Rules (3/3 Required)</h3>
                    <span className="text-[11px] text-[#57534E] font-mono">
                      15M for XAUUSD • 1-HR for Stocks • Closed Bar
                    </span>
                  </div>
                </div>
                <span className="text-[11px] font-mono font-bold px-2 py-0.5 bg-emerald-100 text-emerald-800 border border-emerald-300 rounded">
                  {totalBuySignals} Active BUYs
                </span>
              </div>

              <div className="space-y-1.5 text-xs">
                <div className="p-2.5 rounded bg-white border border-[#E6DDCF] flex items-center justify-between font-mono">
                  <span className="text-[#1C1917] font-semibold">1. Bar Touches Upper BB (20, 2)</span>
                  <span className="text-emerald-700 font-semibold text-[11px]">High &gt;= Upper BB</span>
                </div>
                <div className="p-2.5 rounded bg-white border border-[#E6DDCF] flex items-center justify-between font-mono">
                  <span className="text-[#1C1917] font-semibold">2. Ichimoku T/K Above Mid BB</span>
                  <span className="text-emerald-700 font-semibold text-[11px]">Tenkan &amp; Kijun &gt; Mid BB</span>
                </div>
                <div className="p-2.5 rounded bg-white border border-[#E6DDCF] flex items-center justify-between font-mono">
                  <span className="text-[#1C1917] font-semibold">3. Green Volume Above MA (20)</span>
                  <span className="text-emerald-700 font-semibold text-[11px]">Close &gt;= Open &amp; Vol &gt; MA(20)</span>
                </div>
              </div>

              <div className="bg-rose-50/70 border border-rose-200 rounded p-2.5 text-[11px] text-rose-900 flex items-center gap-1.5 font-mono">
                <ShieldAlert className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                <span>
                  <strong>BUY SL (Outlier Red Vol):</strong> Red candle volume &gt; MA(20) AND greater than previous Green candle volumes.
                </span>
              </div>
            </div>

            {/* SELL Rules */}
            <div className="bg-[#FFFDF7] p-4 rounded-xl border border-[#E6DDCF] hover:border-rose-500/40 space-y-3 shadow-xs transition-colors">
              <div className="flex items-center justify-between border-b border-[#E6DDCF] pb-2.5">
                <div className="flex items-center gap-2.5">
                  <div className="w-7 h-7 rounded-md bg-rose-100 border border-rose-300 flex items-center justify-center text-rose-800">
                    <TrendingDown className="w-4 h-4 text-rose-700" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-[#1C1917]">SELL Entry Rules (3/3 Required)</h3>
                    <span className="text-[11px] text-[#57534E] font-mono">
                      15M for XAUUSD • 1-HR for Stocks • Closed Bar
                    </span>
                  </div>
                </div>
                <span className="text-[11px] font-mono font-bold px-2 py-0.5 bg-rose-100 text-rose-800 border border-rose-300 rounded">
                  {totalSellSignals} Active SELLs
                </span>
              </div>

              <div className="space-y-1.5 text-xs">
                <div className="p-2.5 rounded bg-white border border-[#E6DDCF] flex items-center justify-between font-mono">
                  <span className="text-[#1C1917] font-semibold">1. Bar Touches Lower BB (20, 2)</span>
                  <span className="text-rose-700 font-semibold text-[11px]">Low &lt;= Lower BB</span>
                </div>
                <div className="p-2.5 rounded bg-white border border-[#E6DDCF] flex items-center justify-between font-mono">
                  <span className="text-[#1C1917] font-semibold">2. Ichimoku T/K Below Mid BB</span>
                  <span className="text-rose-700 font-semibold text-[11px]">Tenkan &amp; Kijun &lt; Mid BB</span>
                </div>
                <div className="p-2.5 rounded bg-white border border-[#E6DDCF] flex items-center justify-between font-mono">
                  <span className="text-[#1C1917] font-semibold">3. Volume Above MA (20)</span>
                  <span className="text-rose-700 font-semibold text-[11px]">Vol &gt; MA(20)</span>
                </div>
              </div>

              <div className="bg-emerald-50/70 border border-emerald-200 rounded p-2.5 text-[11px] text-emerald-900 flex items-center gap-1.5 font-mono">
                <ShieldAlert className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                <span>
                  <strong>SELL SL (Outlier Green Vol):</strong> Green candle volume &gt; MA(20) AND greater than previous Red candle volumes.
                </span>
              </div>
            </div>
          </div>

          {/* Execution Integrity & Filter Bar */}
          <div className="bg-white border border-[#E6DDCF] rounded-xl p-3 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 shadow-xs">
            <div className="flex items-center gap-2 text-[#57534E]">
              <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>
                <strong className="text-[#1C1917]">Closed-Candle Execution:</strong> Signals evaluated on the completed bar (
                <code className="bg-[#FAF7F2] border border-[#E6DDCF] px-1 py-0.5 rounded text-emerald-800 font-mono">
                  index [length - 2]
                </code>
                ). Near Buy / Near Sell flags setups with 2 of 3 rules passing.
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-[#57534E] font-semibold">Filter:</span>
              <div className="bg-[#FAF7F2] p-0.5 rounded-lg border border-[#E6DDCF] flex flex-wrap text-[11px]">
                <button
                  onClick={() => setDirectionFilter('ALL')}
                  className={`px-2.5 py-1 rounded transition-colors ${
                    directionFilter === 'ALL'
                      ? 'bg-[#1C1917] text-white font-bold'
                      : 'text-[#57534E] hover:text-[#1C1917]'
                  }`}
                >
                  All ({confluenceTableData.length})
                </button>
                <button
                  onClick={() => setDirectionFilter('ENTRY')}
                  className={`px-2.5 py-1 rounded transition-colors ${
                    directionFilter === 'ENTRY'
                      ? 'bg-emerald-100 text-emerald-900 border border-emerald-300 font-bold'
                      : 'text-[#57534E] hover:text-emerald-700'
                  }`}
                >
                  Bullish ({totalBuySignals})
                </button>
                <button
                  onClick={() => setDirectionFilter('ALMOST_BUY')}
                  className={`px-2.5 py-1 rounded transition-colors flex items-center gap-1 ${
                    directionFilter === 'ALMOST_BUY'
                      ? 'bg-amber-100 text-amber-900 border border-amber-300 font-bold'
                      : 'text-[#57534E] hover:text-amber-700'
                  }`}
                >
                  <Zap className="w-3 h-3 text-amber-600" />
                  Near Buy ({totalAlmostBuySignals})
                </button>
                <button
                  onClick={() => setDirectionFilter('EXIT')}
                  className={`px-2.5 py-1 rounded transition-colors ${
                    directionFilter === 'EXIT'
                      ? 'bg-rose-100 text-rose-900 border border-rose-300 font-bold'
                      : 'text-[#57534E] hover:text-rose-700'
                  }`}
                >
                  Bearish ({totalSellSignals})
                </button>
                <button
                  onClick={() => setDirectionFilter('ALMOST_EXIT')}
                  className={`px-2.5 py-1 rounded transition-colors ${
                    directionFilter === 'ALMOST_EXIT'
                      ? 'bg-orange-100 text-orange-900 border border-orange-300 font-bold'
                      : 'text-[#57534E] hover:text-orange-700'
                  }`}
                >
                  Near Sell ({totalAlmostSellSignals})
                </button>
              </div>
            </div>
          </div>

          {/* Live Scanner Matrix Table */}
          <div className="bg-white rounded-xl border border-[#E6DDCF] overflow-hidden shadow-xs">
            <div className="p-3 bg-[#FAF7F2] border-b border-[#E6DDCF] flex items-center justify-between">
              <span className="text-xs font-bold text-[#1C1917] uppercase tracking-wider flex items-center gap-2">
                <Activity className="w-4 h-4 text-emerald-600" />
                Live Strategy Matrix (Ichimoku Default • BB 20,2 • Vol MA 20)
              </span>
              <div className="flex items-center gap-3">
                <span className="text-xs text-[#57534E] font-mono hidden sm:inline">
                  <span className="text-emerald-700 font-bold">{totalBuySignals} BUYs</span> |{' '}
                  <span className="text-amber-700 font-bold">{totalAlmostBuySignals} Near Buy</span> |{' '}
                  <span className="text-rose-700 font-bold">{totalSellSignals} SELLs</span>
                </span>
                <button
                  onClick={handleSyncLiveCandles}
                  disabled={isSyncing}
                  className="px-2.5 py-1 bg-white hover:bg-[#F5EFEB] disabled:opacity-60 text-[#1C1917] font-semibold rounded border border-[#E6DDCF] flex items-center gap-1.5 text-xs transition-colors cursor-pointer shadow-2xs"
                  title="Force re-fetch of live exchange candles"
                >
                  <RotateCcw className={`w-3.5 h-3.5 text-amber-600 ${isSyncing ? 'animate-spin' : ''}`} />
                  <span>{isSyncing ? 'Syncing...' : 'Sync Live'}</span>
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono">
                <thead className="bg-[#FAF7F2]/60 border-b border-[#E6DDCF] text-[#57534E] uppercase font-bold text-[11px]">
                  <tr>
                    <th className="py-3 px-4">Ticker</th>
                    <th className="py-3 px-2.5 text-center">TF</th>
                    <th className="py-3 px-3">Live / Closed</th>
                    <th className="py-3 px-3">BB (L / M / U)</th>
                    <th className="py-3 px-3">T/K vs Mid BB</th>
                    <th className="py-3 px-3">Vol / MA(20)</th>
                    <th className="py-3 px-3">BUY SL (Red)</th>
                    <th className="py-3 px-3">SELL SL (Green)</th>
                    <th className="py-3 px-3 text-center">Status</th>
                    <th className="py-3 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6DDCF]">
                  {filteredData.map(({ quote, tfLabel, evaluation }) => {
                    const isBuy = evaluation.isMasterEntryTriggered;
                    const isSell = evaluation.isMasterExitTriggered;
                    const isAlmostBuy = evaluation.isAlmostBuy;
                    const isAlmostSell = evaluation.isAlmostExit;
                    const redOutlier = evaluation.buyOutlierRedVolSL;
                    const greenOutlier = evaluation.sellOutlierGreenVolSL;

                    return (
                      <tr
                        key={quote.symbol}
                        className={`transition-colors hover:bg-[#FAF7F2] ${
                          isBuy
                            ? 'bg-emerald-50/50'
                            : isSell
                            ? 'bg-rose-50/50'
                            : isAlmostBuy
                            ? 'bg-amber-50/40'
                            : isAlmostSell
                            ? 'bg-orange-50/30'
                            : 'bg-white'
                        }`}
                      >
                        <td className="py-3 px-4 font-bold text-[#1C1917]">
                          <button
                            onClick={() => {
                              onSelectTicker(quote.symbol);
                              onNavigateToTab('charts');
                            }}
                            className="hover:text-amber-700 transition-colors text-left"
                          >
                            {quote.symbol}
                          </button>
                          <div className="text-[10px] font-sans font-normal text-[#78716C] truncate max-w-[120px]">
                            {quote.name}
                          </div>
                        </td>

                        <td className="py-3 px-2.5 text-center">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                              tfLabel === '15M'
                                ? 'bg-[#FDF4DC] text-[#845306] border-[#F3DA90]'
                                : 'bg-[#FAF7F2] text-[#57534E] border-[#E6DDCF]'
                            }`}
                          >
                            {tfLabel}
                          </span>
                        </td>

                        <td className="py-3 px-3">
                          <div className="text-[#1C1917] font-semibold">{formatCurrency(quote.price)}</div>
                          <div className="text-[10px] text-[#78716C]">
                            Bar: ${evaluation.closedCandleClose.toFixed(2)}{' '}
                            <span className={evaluation.isGreenCandle ? 'text-emerald-700 font-bold' : 'text-rose-700 font-bold'}>
                              {evaluation.isGreenCandle ? 'G' : 'R'}
                            </span>
                          </div>
                        </td>

                        {/* Bollinger Bands (20,2) */}
                        <td className="py-3 px-3">
                          <div className="flex flex-wrap gap-1 mb-0.5">
                            {evaluation.touchedUpperBB && (
                              <span className="text-[9px] px-1 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-300 font-bold">
                                Upper Touch
                              </span>
                            )}
                            {evaluation.touchedLowerBB && (
                              <span className="text-[9px] px-1 py-0.5 rounded bg-rose-100 text-rose-800 border border-rose-300 font-bold">
                                Lower Touch
                              </span>
                            )}
                            {!evaluation.touchedUpperBB && !evaluation.touchedLowerBB && (
                              <span className="text-[9px] px-1 py-0.5 rounded bg-[#FAF7F2] text-[#78716C] border border-[#E6DDCF]">
                                Inside Bands
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-[#57534E]">
                            {evaluation.lowerBB > 0
                              ? `${evaluation.lowerBB.toFixed(2)} / ${evaluation.midBB.toFixed(2)} / ${evaluation.upperBB.toFixed(2)}`
                              : '—'}
                          </div>
                        </td>

                        {/* Ichimoku Tenkan & Kijun vs Mid BB */}
                        <td className="py-3 px-3">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${
                                evaluation.tkAboveMidBB
                                  ? 'bg-emerald-500'
                                  : evaluation.tkBelowMidBB
                                  ? 'bg-rose-500'
                                  : 'bg-amber-400'
                              }`}
                            />
                            <span
                              className={`text-[11px] font-semibold ${
                                evaluation.tkAboveMidBB
                                  ? 'text-emerald-700'
                                  : evaluation.tkBelowMidBB
                                  ? 'text-rose-700'
                                  : 'text-[#57534E]'
                              }`}
                            >
                              {evaluation.tkAboveMidBB
                                ? 'Both > Mid BB'
                                : evaluation.tkBelowMidBB
                                ? 'Both < Mid BB'
                                : 'Split / At Mid'}
                            </span>
                          </div>
                          <div className="text-[10px] text-[#78716C]">
                            T:{evaluation.tenkan.toFixed(2)} K:{evaluation.kijun.toFixed(2)}
                          </div>
                        </td>

                        {/* Volume vs MA(20) */}
                        <td className="py-3 px-3">
                          <div className="flex items-center gap-1">
                            <span
                              className={`text-[11px] font-bold px-1.5 py-0.5 rounded border ${
                                evaluation.volGreenAboveMA
                                  ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                                  : evaluation.volAboveMA && !evaluation.isGreenCandle
                                  ? 'bg-rose-100 text-rose-800 border-rose-300'
                                  : 'bg-[#FAF7F2] text-[#57534E] border-[#E6DDCF]'
                              }`}
                            >
                              {evaluation.volumeRatio.toFixed(2)}x MA
                            </span>
                          </div>
                          <div className="text-[10px] text-[#78716C] mt-0.5">
                            {formatCompactVol(evaluation.barVolume)} / {formatCompactVol(evaluation.volMA20)}
                          </div>
                        </td>

                        {/* BUY SL: Red Outlier Volume */}
                        <td className="py-3 px-3">
                          {redOutlier ? (
                            <div>
                              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 border border-rose-300">
                                SL TRIGGERED
                              </span>
                              <div className="text-[10px] text-rose-700 mt-0.5">
                                Ref: ${evaluation.buyOutlierSLPrice.toFixed(2)}
                              </div>
                            </div>
                          ) : evaluation.buyOutlierSLPrice > 0 ? (
                            <div className="text-[10px] text-[#57534E]">
                              <span className="text-[#1C1917] font-semibold">
                                ${evaluation.buyOutlierSLPrice.toFixed(2)}
                              </span>
                              <div className="text-[9px] text-[#78716C]">
                                Prev G: {formatCompactVol(evaluation.maxPrevGreenVol)}
                              </div>
                            </div>
                          ) : (
                            <span className="text-[10px] text-[#78716C]">Safe</span>
                          )}
                        </td>

                        {/* SELL SL: Green Outlier Volume */}
                        <td className="py-3 px-3">
                          {greenOutlier ? (
                            <div>
                              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-300">
                                SL TRIGGERED
                              </span>
                              <div className="text-[10px] text-emerald-700 mt-0.5">
                                Ref: ${evaluation.sellOutlierSLPrice.toFixed(2)}
                              </div>
                            </div>
                          ) : evaluation.sellOutlierSLPrice > 0 ? (
                            <div className="text-[10px] text-[#57534E]">
                              <span className="text-[#1C1917] font-semibold">
                                ${evaluation.sellOutlierSLPrice.toFixed(2)}
                              </span>
                              <div className="text-[9px] text-[#78716C]">
                                Prev R: {formatCompactVol(evaluation.maxPrevRedVol)}
                              </div>
                            </div>
                          ) : (
                            <span className="text-[10px] text-[#78716C]">Safe</span>
                          )}
                        </td>

                        {/* Overall Status */}
                        <td className="py-3 px-3 text-center">
                          {isBuy ? (
                            <span className="px-2 py-1 rounded bg-emerald-100 text-emerald-800 border border-emerald-300 font-bold text-[11px] inline-flex items-center gap-1 whitespace-nowrap">
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                              3/3 BUY
                            </span>
                          ) : isSell ? (
                            <span className="px-2 py-1 rounded bg-rose-100 text-rose-800 border border-rose-300 font-bold text-[11px] inline-flex items-center gap-1 whitespace-nowrap">
                              <TrendingDown className="w-3.5 h-3.5 text-rose-600" />
                              3/3 SELL
                            </span>
                          ) : isAlmostBuy ? (
                            <div className="flex flex-col items-center">
                              <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 font-bold text-[11px] inline-flex items-center gap-1 whitespace-nowrap">
                                <Zap className="w-3 h-3 text-amber-600" />
                                Near Buy (2/3)
                              </span>
                              <span
                                className="text-[9px] text-amber-700 mt-0.5 max-w-[140px] truncate"
                                title={evaluation.almostBuyMissingConditions.join('; ')}
                              >
                                Need: {evaluation.almostBuyMissingConditions[0] || '1 rule'}
                              </span>
                            </div>
                          ) : isAlmostSell ? (
                            <div className="flex flex-col items-center">
                              <span className="px-2 py-0.5 rounded bg-orange-100 text-orange-800 border border-orange-300 font-bold text-[11px] inline-flex items-center gap-1 whitespace-nowrap">
                                <AlertCircle className="w-3 h-3 text-orange-600" />
                                Near Sell (2/3)
                              </span>
                              <span
                                className="text-[9px] text-orange-700 mt-0.5 max-w-[140px] truncate"
                                title={evaluation.almostExitMissingConditions.join('; ')}
                              >
                                Need: {evaluation.almostExitMissingConditions[0] || '1 rule'}
                              </span>
                            </div>
                          ) : (
                            <span className="px-2 py-0.5 rounded bg-[#FAF7F2] text-[#57534E] border border-[#E6DDCF] text-[10px] whitespace-nowrap">
                              B:{evaluation.buyRulesPassedCount}/3 • S:{evaluation.sellRulesPassedCount}/3
                            </span>
                          )}
                        </td>

                        {/* Actions */}
                        <td className="py-3 px-4 text-right">
                          <div className="flex items-center justify-end gap-2">
                            <button
                              onClick={() => {
                                onSelectTicker(quote.symbol);
                                onNavigateToTab('charts');
                              }}
                              className="px-2.5 py-1 bg-white hover:bg-[#F5EFEB] text-[#1C1917] font-semibold border border-[#E6DDCF] rounded text-xs transition-colors flex items-center gap-1 shadow-2xs"
                            >
                              <Eye className="w-3 h-3 text-amber-600" /> Chart
                            </button>
                            <button
                              onClick={() =>
                                onOpenNewPositionWithTicker(
                                  quote.symbol,
                                  quote.price,
                                  evaluation.buyOutlierSLPrice > 0 ? evaluation.buyOutlierSLPrice : undefined
                                )
                              }
                              className={`px-2.5 py-1 rounded text-xs font-semibold transition-colors flex items-center gap-1 shadow-2xs ${
                                isBuy
                                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                                  : isSell
                                  ? 'bg-rose-600 hover:bg-rose-700 text-white'
                                  : isAlmostBuy
                                  ? 'bg-amber-600 hover:bg-amber-700 text-white font-bold'
                                  : 'bg-[#FAF7F2] hover:bg-[#F5EFEB] text-[#1C1917] border border-[#E6DDCF]'
                              }`}
                            >
                              <Plus className="w-3 h-3" /> {isAlmostBuy ? 'Prepare' : 'Trade'}
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SUB-VIEW 2: Live Alert Feed */}
      {activeSubTab === 'feed' && (
        <div className="space-y-3">
          <div className="bg-white px-4 py-2.5 rounded-xl border border-[#E6DDCF] flex items-center justify-between text-xs font-mono shadow-xs">
            <div className="flex items-center space-x-2 text-[#57534E]">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              <span>
                Session Alerts: <strong className="text-[#1C1917]">{alerts.length}</strong> / {maxAlertsPerSession} cap
              </span>
            </div>
            <div className="flex items-center space-x-2">
              <span className="text-[#57534E]">Max Alerts:</span>
              <select
                value={maxAlertsPerSession}
                onChange={e => onUpdateMaxAlerts(Number(e.target.value))}
                className="bg-[#FAF7F2] border border-[#E6DDCF] text-[#1C1917] rounded px-2 py-0.5 text-xs font-mono"
              >
                <option value={5}>5 per session</option>
                <option value={10}>10 per session</option>
                <option value={15}>15 per session</option>
                <option value={25}>25 per session</option>
              </select>
            </div>
          </div>

          {alerts.length === 0 ? (
            <div className="bg-white p-8 rounded-xl border border-[#E6DDCF] text-center space-y-3 shadow-xs">
              <div className="w-12 h-12 rounded-full bg-[#FAF7F2] border border-[#E6DDCF] mx-auto flex items-center justify-center">
                <Bell className="w-6 h-6 text-[#78716C]" />
              </div>
              <h3 className="text-sm font-bold text-[#1C1917]">No Active Strategy Alerts</h3>
              <p className="text-xs text-[#57534E] max-w-md mx-auto">
                Alerts trigger automatically when a closed candle (15M for XAUUSD, 1-HR for Stocks) meets all 3 BUY/SELL rules or fires a Red/Green outlier volume Stop Loss.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {Array.from<SignalAlert>(new Map<string, SignalAlert>(alerts.map(a => [a.id, a])).values()).map(alert => {
                const isBullish = alert.direction === 'BULLISH';
                return (
                  <div
                    key={alert.id}
                    className={`bg-white rounded-xl border p-4 space-y-3 shadow-xs transition-all ${
                      isBullish
                        ? 'border-emerald-300 hover:border-emerald-400'
                        : 'border-rose-300 hover:border-rose-400'
                    }`}
                  >
                    <div className="flex items-start justify-between">
                      <div className="flex items-center space-x-2">
                        <span className="text-base font-bold text-[#1C1917]">{alert.ticker}</span>
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold font-mono border ${
                            isBullish
                              ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                              : 'bg-rose-100 text-rose-800 border-rose-300'
                          }`}
                        >
                          {alert.ruleName || (isBullish ? 'BUY SIGNAL' : 'SELL / SL SIGNAL')}
                        </span>
                      </div>
                      <button
                        onClick={() => onDismissAlert(alert.id)}
                        className="text-[#78716C] hover:text-[#1C1917] p-1 transition-colors"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>

                    <p className="text-xs text-[#1C1917] leading-relaxed bg-[#FAF7F2] p-2.5 rounded border border-[#E6DDCF] font-mono">
                      {alert.reason}
                    </p>

                    <div className="flex items-center justify-between text-xs font-mono text-[#57534E]">
                      <span>
                        Trigger Price: <strong className="text-[#1C1917]">{formatCurrency(alert.triggerPrice)}</strong>
                      </span>
                      <span>
                        Time: {new Date(alert.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 pt-2 border-t border-[#E6DDCF]">
                      <button
                        onClick={() => {
                          onSelectTicker(alert.ticker);
                          onNavigateToTab('charts');
                        }}
                        className="flex-1 py-1.5 px-3 bg-[#FAF7F2] hover:bg-[#F5EFEB] text-[#1C1917] border border-[#E6DDCF] rounded-lg text-xs font-semibold transition-colors flex items-center justify-center gap-1"
                      >
                        <Eye className="w-3.5 h-3.5 text-amber-600" />
                        View Chart
                      </button>

                      <button
                        onClick={() =>
                          onOpenNewPositionWithTicker(
                            alert.ticker,
                            alert.triggerPrice,
                            alert.confluenceStatus?.buyOutlierSLPrice && alert.confluenceStatus.buyOutlierSLPrice > 0
                              ? alert.confluenceStatus.buyOutlierSLPrice
                              : undefined
                          )
                        }
                        className={`flex-1 py-1.5 px-3 rounded-lg text-xs font-semibold transition-colors flex items-center justify-center gap-1 shadow-2xs ${
                          isBullish
                            ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                            : 'bg-rose-600 hover:bg-rose-700 text-white'
                        }`}
                      >
                        <Plus className="w-3.5 h-3.5" />
                        {isBullish ? 'Open Long' : 'Log Exit / Short'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* SUB-VIEW 3: Strategy Parameters Configurator */}
      {activeSubTab === 'rules' && (
        <div className="space-y-4">
          <div className="bg-white p-5 rounded-xl border border-[#E6DDCF] space-y-4 shadow-xs">
            <div className="border-b border-[#E6DDCF] pb-3">
              <h3 className="text-sm font-bold text-[#1C1917] flex items-center gap-2">
                <Sliders className="w-4 h-4 text-amber-600" />
                Strategy Indicator Parameters
              </h3>
              <p className="text-xs text-[#57534E] mt-1">
                Default settings: Ichimoku (9, 26, 52, 26), Bollinger Bands (20, 2), and Volume MA (20). Applied to 15M for XAUUSD and 1-HR for Stocks.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {/* Ichimoku Settings */}
              <div className="bg-[#FAF7F2] p-4 rounded-lg border border-[#E6DDCF] space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-[#1C1917] text-xs flex items-center gap-1.5">
                    <Cloud className="w-4 h-4 text-amber-600" /> Ichimoku Kinko Hyo
                  </span>
                  <span className="text-[10px] text-[#57534E] font-mono">Default (9,26,52,26)</span>
                </div>

                <div className="space-y-2 text-xs">
                  <div>
                    <label className="text-[#57534E] block mb-1 font-medium">Tenkan-sen Period</label>
                    <input
                      type="number"
                      value={masterRule?.params?.tenkanPeriod ?? 9}
                      onChange={e => updateRuleParam('tenkanPeriod', Number(e.target.value))}
                      className="w-full bg-white border border-[#E6DDCF] rounded p-1.5 text-[#1C1917] font-mono"
                    />
                  </div>
                  <div>
                    <label className="text-[#57534E] block mb-1 font-medium">Kijun-sen Period</label>
                    <input
                      type="number"
                      value={masterRule?.params?.kijunPeriod ?? 26}
                      onChange={e => updateRuleParam('kijunPeriod', Number(e.target.value))}
                      className="w-full bg-white border border-[#E6DDCF] rounded p-1.5 text-[#1C1917] font-mono"
                    />
                  </div>
                  <div>
                    <label className="text-[#57534E] block mb-1 font-medium">Senkou Span B Period</label>
                    <input
                      type="number"
                      value={masterRule?.params?.senkouBPeriod ?? 52}
                      onChange={e => updateRuleParam('senkouBPeriod', Number(e.target.value))}
                      className="w-full bg-white border border-[#E6DDCF] rounded p-1.5 text-[#1C1917] font-mono"
                    />
                  </div>
                </div>
              </div>

              {/* Bollinger Bands Settings */}
              <div className="bg-[#FAF7F2] p-4 rounded-lg border border-[#E6DDCF] space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-[#1C1917] text-xs flex items-center gap-1.5">
                    <Activity className="w-4 h-4 text-sky-600" /> Bollinger Bands
                  </span>
                  <span className="text-[10px] text-[#57534E] font-mono">Default (20, 2)</span>
                </div>

                <div className="space-y-2 text-xs">
                  <div>
                    <label className="text-[#57534E] block mb-1 font-medium">Basis Length (SMA)</label>
                    <input
                      type="number"
                      value={masterRule?.params?.bbPeriod ?? 20}
                      onChange={e => updateRuleParam('bbPeriod', Number(e.target.value))}
                      className="w-full bg-white border border-[#E6DDCF] rounded p-1.5 text-[#1C1917] font-mono"
                    />
                  </div>
                  <div>
                    <label className="text-[#57534E] block mb-1 font-medium">StdDev Multiplier</label>
                    <input
                      type="number"
                      step="0.1"
                      value={masterRule?.params?.bbStdDev ?? 2}
                      onChange={e => updateRuleParam('bbStdDev', Number(e.target.value))}
                      className="w-full bg-white border border-[#E6DDCF] rounded p-1.5 text-[#1C1917] font-mono"
                    />
                  </div>
                  <div className="p-2 rounded bg-white border border-[#E6DDCF] text-[10px] text-[#57534E] font-mono">
                    BUY checks High &gt;= Upper BB &amp; T/K &gt; Mid BB. SELL checks Low &lt;= Lower BB &amp; T/K &lt; Mid BB.
                  </div>
                </div>
              </div>

              {/* Volume MA & Outlier SL Settings */}
              <div className="bg-[#FAF7F2] p-4 rounded-lg border border-[#E6DDCF] space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-[#1C1917] text-xs flex items-center gap-1.5">
                    <Volume2 className="w-4 h-4 text-emerald-600" /> Volume &amp; Outlier SL
                  </span>
                  <span className="text-[10px] text-[#57534E] font-mono">MA Length = 20</span>
                </div>

                <div className="space-y-2 text-xs">
                  <div>
                    <label className="text-[#57534E] block mb-1 font-medium">Volume MA Length</label>
                    <input
                      type="number"
                      value={masterRule?.params?.volumeMaPeriod ?? 20}
                      onChange={e => updateRuleParam('volumeMaPeriod', Number(e.target.value))}
                      className="w-full bg-white border border-[#E6DDCF] rounded p-1.5 text-[#1C1917] font-mono font-bold"
                    />
                  </div>
                  <div>
                    <label className="text-[#57534E] block mb-1 font-medium">Outlier Lookback Bars</label>
                    <input
                      type="number"
                      value={masterRule?.params?.outlierLookbackBars ?? 20}
                      onChange={e => updateRuleParam('outlierLookbackBars', Number(e.target.value))}
                      className="w-full bg-white border border-[#E6DDCF] rounded p-1.5 text-[#1C1917] font-mono"
                    />
                  </div>
                  <div className="p-2 rounded bg-white border border-[#E6DDCF] text-[10px] text-[#57534E] font-mono">
                    Outlier SL triggers when opposite-color bar volume exceeds MA and all prior bars in the lookback window.
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SUB-VIEW 4: Accuracy & Win Rates */}
      {activeSubTab === 'accuracy' && (
        <div className="space-y-4">
          <div className="bg-white p-4 rounded-xl border border-[#E6DDCF] shadow-xs">
            <h3 className="text-sm font-bold text-[#1C1917] flex items-center gap-2">
              <Award className="w-4 h-4 text-amber-600" />
              Ichimoku + BB (20,2) + Vol MA(20) Strategy Accuracy
            </h3>
            <p className="text-xs text-[#57534E] mt-1">
              Forward signal statistics accumulate as live signals trigger. Run the Backtester tab to evaluate historical performance across stocks or XAUUSD.
            </p>
          </div>

          <div className="bg-white rounded-xl border border-[#E6DDCF] overflow-hidden shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm font-mono">
                <thead className="bg-[#FAF7F2] border-b border-[#E6DDCF] text-xs text-[#57534E] uppercase tracking-wider">
                  <tr>
                    <th className="py-3 px-4">Strategy Rule Name</th>
                    <th className="py-3 px-3 text-center">Triggers</th>
                    <th className="py-3 px-3 text-right">1D Win Rate</th>
                    <th className="py-3 px-3 text-right">3D Win Rate</th>
                    <th className="py-3 px-3 text-right">5D Win Rate</th>
                    <th className="py-3 px-3 text-right">Avg 3D Return</th>
                    <th className="py-3 px-4 text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6DDCF]">
                  {accuracyStats.map(stat => {
                    const hasData = stat.totalTriggers > 0;
                    return (
                      <tr key={stat.ruleId} className="hover:bg-[#FAF7F2] transition-colors">
                        <td className="py-3 px-4 font-sans font-semibold text-[#1C1917]">{stat.ruleName}</td>
                        <td className="py-3 px-3 text-center text-[#57534E]">{stat.totalTriggers}</td>
                        <td className="py-3 px-3 text-right text-[#1C1917] font-semibold">
                          {hasData ? `${stat.winRate1D.toFixed(1)}%` : '—'}
                        </td>
                        <td className="py-3 px-3 text-right text-[#1C1917] font-semibold">
                          {hasData ? `${stat.winRate3D.toFixed(1)}%` : '—'}
                        </td>
                        <td className="py-3 px-3 text-right text-[#1C1917] font-semibold">
                          {hasData ? `${stat.winRate5D.toFixed(1)}%` : '—'}
                        </td>
                        <td className="py-3 px-3 text-right font-semibold text-[#1C1917]">
                          {hasData ? `${stat.avgReturnPct3D >= 0 ? '+' : ''}${stat.avgReturnPct3D.toFixed(2)}%` : '—'}
                        </td>
                        <td className="py-3 px-4 text-center font-sans">
                          {hasData ? (
                            <span className="text-[10px] font-bold px-2 py-0.5 bg-emerald-100 text-emerald-800 border border-emerald-300 rounded">
                              Tracking
                            </span>
                          ) : (
                            <span className="text-[10px] font-semibold px-2 py-0.5 bg-[#FAF7F2] text-[#78716C] border border-[#E6DDCF] rounded">
                              Collecting Signals
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
