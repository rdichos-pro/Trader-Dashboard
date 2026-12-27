import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarSeries,
  CandlestickSeries,
  ColorType,
  createChart,
  createSeriesMarkers,
  CrosshairMode,
  HistogramSeries,
  IChartApi,
  ISeriesApi,
  ISeriesMarkersPluginApi,
  LineSeries,
  LineStyle,
  SeriesMarker,
  Time,
  UTCTimestamp,
} from 'lightweight-charts';
import { RefreshCw, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { Candle, Position } from '../types/trading';
import { marketDataService } from '../services/marketDataService';
import { computeVolumeOutlierMetrics, enrichCandlesWithIndicators, isGoldTicker } from '../utils/indicators';
import { usePersistedState } from '../utils/usePersistedState';

export interface StrategyChartStyleConfig {
  showTenkan: boolean;
  tenkanColor: string;
  showKijun: boolean;
  kijunColor: string;
  showCloud: boolean;
  showChikou: boolean;
  showBBBasis: boolean;
  bbBasisColor: string;
  showBBBands: boolean;
  bbBandColor: string;
  showVolume: boolean;
  showVolumeMA: boolean;
  volumeMAColor: string;
  chartType?: 'bars' | 'candles';
  candleTheme: 'monochrome' | 'classic';
  showSignalMarkers: boolean;
  showOutlierMarkers: boolean;
  showPositionLines?: boolean;
}

export const DEFAULT_STRATEGY_CHART_STYLE: StrategyChartStyleConfig = {
  showTenkan: true,
  tenkanColor: '#3B82F6', // Blue
  showKijun: true,
  kijunColor: '#EF4444', // Red
  showCloud: false, // Hidden: Leading Span A, Leading Span B, Kumo cloud, fill
  showChikou: false, // Hidden: Lagging Span
  showBBBasis: true,
  bbBasisColor: '#EAB308', // Yellow
  showBBBands: true,
  bbBandColor: '#F97316', // Orange
  showVolume: true,
  showVolumeMA: true,
  volumeMAColor: '#9CA3AF', // Grey
  chartType: 'bars', // Default to clean OHLC Bars
  candleTheme: 'monochrome',
  showSignalMarkers: true,
  showOutlierMarkers: false,
  showPositionLines: true,
};

export interface StrategyChartWidgetProps {
  symbol: string;
  interval?: string; // '1', '5', '15', '30', '60', '240', 'D', 'W'
  candles?: Candle[];
  positions?: Position[];
  containerHeight?: string | number;
  height?: string | number;
  className?: string;
}

const normalizeTicker = (sym: string): string => {
  const cleaned = String(sym || '')
    .toUpperCase()
    .replace(/^[A-Z0-9_]+:/, '')
    .replace(/\//g, '')
    .trim();
  if (
    isGoldTicker(cleaned) ||
    cleaned === 'XAUUSD' ||
    cleaned === 'XAUUSDT' ||
    cleaned === 'GC=F' ||
    cleaned === 'PAXGUSDT'
  ) {
    return 'XAUUSD';
  }
  return cleaned;
};

const toDateKey = (unixSec: number): string => {
  return new Date(unixSec * 1000).toISOString().slice(0, 10);
};

const getRangeForInterval = (interval: string): '1D' | '5D' | '1M' | '3M' | '6M' | '1Y' => {
  switch (interval) {
    case '1':
    case '3':
    case '5':
      return '1M';
    case '15':
    case '30':
      return '1M';
    case '60':
      return '3M';
    case '240':
      return '6M';
    case 'W':
    case 'D':
    default:
      return '1Y';
  }
};

const formatIntervalLabel = (interval: string): string => {
  if (interval === '60') return '1H';
  if (interval === '240') return '4H';
  if (interval === 'D') return '1D';
  if (interval === 'W') return '1W';
  return `${interval}m`;
};

const parseCandleTimeToUnix = (raw: string | number): number | null => {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 1e12 ? Math.floor(raw / 1000) : Math.floor(raw);
  }
  const str = String(raw || '').trim();
  if (!str) return null;
  if (/^\d+$/.test(str)) {
    const num = Number(str);
    return num > 1e12 ? Math.floor(num / 1000) : Math.floor(num);
  }
  const parsed = Date.parse(str);
  if (!Number.isNaN(parsed)) {
    return Math.floor(parsed / 1000);
  }
  return null;
};

const formatCompactVol = (val?: number): string => {
  if (!val || !Number.isFinite(val)) return '—';
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(2)}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1)}K`;
  return val.toFixed(0);
};

const formatPrice = (val?: number): string => {
  if (val === undefined || !Number.isFinite(val)) return '—';
  return val >= 1000 ? val.toFixed(2) : val.toFixed(2);
};

interface EnrichedChartBar {
  time: UTCTimestamp;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  tenkan?: number;
  kijun?: number;
  senkouA?: number;
  senkouB?: number;
  chikou?: number;
  upperBB?: number;
  middleBB?: number;
  lowerBB?: number;
  avgVolume20?: number;
  isGreen: boolean;
  isBuy: boolean;
  isSell: boolean;
  isRedOutlierSL: boolean;
  isGreenOutlierSL: boolean;
}

export const StrategyChartWidget: React.FC<StrategyChartWidgetProps> = ({
  symbol,
  interval = '60',
  candles: externalCandles,
  positions = [],
  containerHeight = '560px',
  height,
  className = '',
}) => {
  const effectiveHeight = height || containerHeight;
  const chartContainerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const priceSeriesRef = useRef<ISeriesApi<'Bar' | 'Candlestick'> | null>(null);
  const markersPluginRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);

  const [styleConfig, setStyleConfig] = usePersistedState<StrategyChartStyleConfig>(
    'custom_strategy_chart_style_v1',
    DEFAULT_STRATEGY_CHART_STYLE
  );
  const [showSettings, setShowSettings] = useState(false);

  const [fetchedCandles, setFetchedCandles] = useState<Candle[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [hoverBar, setHoverBar] = useState<EnrichedChartBar | null>(null);

  const requestIdRef = useRef(0);

  const loadCandles = async (force = false) => {
    if (!symbol) return;
    const reqId = ++requestIdRef.current;
    setIsLoading(true);
    try {
      const range = getRangeForInterval(interval);
      let data: Candle[];
      if (interval === '3') {
        const raw1m = await marketDataService.getCandles(symbol, range, '1', force);
        data = raw1m.length > 0 ? marketDataService.aggregateCandles(raw1m, 3) : [];
      } else {
        const resolution: '1' | '5' | '15' | '30' | '60' | '240' | 'D' =
          interval === '1' ||
          interval === '5' ||
          interval === '15' ||
          interval === '30' ||
          interval === '60' ||
          interval === '240' ||
          interval === 'D'
            ? interval
            : '60';
        data = await marketDataService.getCandles(symbol, range, resolution, force);
      }
      if (reqId === requestIdRef.current && Array.isArray(data) && data.length > 0) {
        setFetchedCandles(data);
      }
    } catch (err) {
      console.warn(`StrategyChartWidget: failed to fetch candles for ${symbol} (${interval})`, err);
    } finally {
      if (reqId === requestIdRef.current) {
        setIsLoading(false);
      }
    }
  };

  useEffect(() => {
    if (externalCandles && externalCandles.length > 0) {
      requestIdRef.current += 1;
      setFetchedCandles(externalCandles);
      setIsLoading(false);
      return;
    }
    loadCandles(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, interval, externalCandles]);

  // Enrich candles with Ichimoku (9,26,52,26), BB (20,2), Vol MA(20), and BUY/SELL/Outlier SL signals
  const enrichedBars = useMemo<EnrichedChartBar[]>(() => {
    const source = fetchedCandles && fetchedCandles.length > 0 ? fetchedCandles : [];
    if (source.length === 0) return [];

    // Normalize & deduplicate ascending by unix timestamp
    const byTime = new Map<number, Candle>();
    for (const c of source) {
      const t = parseCandleTimeToUnix(c.time);
      if (t === null || !Number.isFinite(c.close) || c.close <= 0) continue;
      byTime.set(t, c);
    }
    const sortedEntries = Array.from(byTime.entries()).sort((a, b) => a[0] - b[0]);
    const cleanCandles = sortedEntries.map(([, c]) => c);
    const enriched = enrichCandlesWithIndicators(cleanCandles);

    const bars: EnrichedChartBar[] = enriched.map((c, idx) => {
      const t = sortedEntries[idx][0] as UTCTimestamp;
      const upperBB = c.upperBB;
      const middleBB = c.middleBB;
      const lowerBB = c.lowerBB;
      const tenkan = c.tenkan;
      const kijun = c.kijun;
      const volMetrics = computeVolumeOutlierMetrics(enriched, idx, 20);
      const isGreen = c.close >= c.open;

      const hasValid =
        idx >= 20 &&
        upperBB !== undefined &&
        middleBB !== undefined &&
        lowerBB !== undefined &&
        tenkan !== undefined &&
        kijun !== undefined;

      const isBuy =
        hasValid &&
        c.high >= (upperBB as number) &&
        (tenkan as number) > (middleBB as number) &&
        (kijun as number) > (middleBB as number) &&
        volMetrics.volGreenAboveMA;

      const isSell =
        hasValid &&
        c.low <= (lowerBB as number) &&
        (tenkan as number) < (middleBB as number) &&
        (kijun as number) < (middleBB as number) &&
        volMetrics.volAboveMA;

      return {
        time: t,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume || 0,
        tenkan,
        kijun,
        senkouA: c.senkouA,
        senkouB: c.senkouB,
        chikou: c.chikou,
        upperBB,
        middleBB,
        lowerBB,
        avgVolume20: volMetrics.volMA20 || c.avgVolume20,
        isGreen,
        isBuy,
        isSell,
        isRedOutlierSL: hasValid && volMetrics.isRedOutlierSL,
        isGreenOutlierSL: hasValid && volMetrics.isGreenOutlierSL,
      };
    });

    return bars;
  }, [fetchedCandles]);

  const barsByTimeRef = useRef<Map<number, EnrichedChartBar>>(new Map());
  useEffect(() => {
    const map = new Map<number, EnrichedChartBar>();
    for (const b of enrichedBars) {
      map.set(Number(b.time), b);
    }
    barsByTimeRef.current = map;
  }, [enrichedBars]);

  // Filter open positions matching the active chart symbol
  const matchingPositions = useMemo<Position[]>(() => {
    const target = normalizeTicker(symbol);
    if (!target || !Array.isArray(positions)) return [];
    return positions.filter(p => p.status !== 'CLOSED' && normalizeTicker(p.ticker) === target);
  }, [positions, symbol]);

  // Create & update chart whenever bars or style settings change
  useEffect(() => {
    const container = chartContainerRef.current;
    if (!container) return;

    // Tear down prior chart cleanly
    if (chartRef.current) {
      chartRef.current.remove();
      chartRef.current = null;
      priceSeriesRef.current = null;
      markersPluginRef.current = null;
    }

    const chart = createChart(container, {
      width: container.clientWidth || 600,
      height: container.clientHeight || 480,
      layout: {
        background: { type: ColorType.Solid, color: '#0B0E14' },
        textColor: '#CBD5E1',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: 'rgba(148, 163, 184, 0.08)' },
        horzLines: { color: 'rgba(148, 163, 184, 0.08)' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: 'rgba(212, 175, 55, 0.45)', labelBackgroundColor: '#1E293B' },
        horzLine: { color: 'rgba(212, 175, 55, 0.45)', labelBackgroundColor: '#1E293B' },
      },
      rightPriceScale: {
        borderColor: 'rgba(148, 163, 184, 0.16)',
        scaleMargins: {
          top: 0.08,
          bottom: styleConfig.showVolume || styleConfig.showVolumeMA ? 0.24 : 0.06,
        },
      },
      timeScale: {
        borderColor: 'rgba(148, 163, 184, 0.16)',
        timeVisible: interval !== 'D' && interval !== 'W',
        secondsVisible: false,
      },
    });

    chartRef.current = chart;

    // 1. Price Series: OHLC Bars (default) or Candlesticks
    // Include nearby open position levels (Entry / SL / TP) in autoscale so lines never clip off-screen
    const showPositions = styleConfig.showPositionLines !== false;
    const positionLevelsToScale: number[] = [];
    if (showPositions && matchingPositions.length > 0) {
      for (const pos of matchingPositions) {
        const entry = Number(pos.entryPrice);
        const sl = Number(pos.stopLossPrice);
        const tp = Number(pos.takeProfitPrice);
        if (Number.isFinite(entry) && entry > 0) positionLevelsToScale.push(entry);
        if (Number.isFinite(sl) && sl > 0) positionLevelsToScale.push(sl);
        if (Number.isFinite(tp) && tp > 0) positionLevelsToScale.push(tp);
      }
    }

    const positionAutoscaleProvider = (
      baseImplementation: () => { priceRange: { minValue: number; maxValue: number } | null; margins?: { above: number; below: number } } | null
    ) => {
      const res = baseImplementation();
      if (!res || !res.priceRange || positionLevelsToScale.length === 0) return res;
      let { minValue, maxValue } = res.priceRange;
      const mid = (minValue + maxValue) / 2;
      if (mid <= 0) return res;
      // Only expand axis for realistic nearby levels (±35% of current price) so stale/extreme prices don't squash bars
      const minAllowed = mid * 0.65;
      const maxAllowed = mid * 1.35;
      for (const level of positionLevelsToScale) {
        if (level >= minAllowed && level <= maxAllowed) {
          if (level < minValue) minValue = level;
          if (level > maxValue) maxValue = level;
        }
      }
      const pad = (maxValue - minValue) * 0.04;
      return {
        ...res,
        priceRange: {
          minValue: minValue - pad,
          maxValue: maxValue + pad,
        },
      };
    };

    const upColor = styleConfig.candleTheme === 'classic' ? '#22C55E' : '#D1D5DB';
    const downColor = styleConfig.candleTheme === 'classic' ? '#EF4444' : '#6B7280';
    const useBars = (styleConfig.chartType ?? 'bars') === 'bars';
    const priceSeries = useBars
      ? chart.addSeries(BarSeries, {
          upColor,
          downColor,
          openVisible: true,
          thinBars: false,
          autoscaleInfoProvider: positionAutoscaleProvider,
        })
      : chart.addSeries(CandlestickSeries, {
          upColor,
          downColor,
          borderUpColor: upColor,
          borderDownColor: downColor,
          wickUpColor: upColor,
          wickDownColor: downColor,
          autoscaleInfoProvider: positionAutoscaleProvider,
        });
    priceSeriesRef.current = priceSeries;
    priceSeries.setData(
      enrichedBars.map(b => ({
        time: b.time,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      }))
    );

    // 2. Bollinger Bands (20, 2) — Basis yellow, Upper & Lower orange
    if (styleConfig.showBBBasis) {
      const bbBasis = chart.addSeries(LineSeries, {
        color: styleConfig.bbBasisColor,
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: true,
        title: 'BB Basis',
      });
      bbBasis.setData(
        enrichedBars
          .filter(b => b.middleBB !== undefined && Number.isFinite(b.middleBB))
          .map(b => ({ time: b.time, value: b.middleBB as number }))
      );
    }

    if (styleConfig.showBBBands) {
      const bbUpper = chart.addSeries(LineSeries, {
        color: styleConfig.bbBandColor,
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: true,
        title: 'BB Up',
      });
      bbUpper.setData(
        enrichedBars
          .filter(b => b.upperBB !== undefined && Number.isFinite(b.upperBB))
          .map(b => ({ time: b.time, value: b.upperBB as number }))
      );

      const bbLower = chart.addSeries(LineSeries, {
        color: styleConfig.bbBandColor,
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: true,
        title: 'BB Low',
      });
      bbLower.setData(
        enrichedBars
          .filter(b => b.lowerBB !== undefined && Number.isFinite(b.lowerBB))
          .map(b => ({ time: b.time, value: b.lowerBB as number }))
      );
    }

    // 3. Ichimoku (9, 26, 52, 26) — ONLY Tenkan & Kijun shown by default; Cloud & Chikou hidden
    if (styleConfig.showTenkan) {
      const tenkanSeries = chart.addSeries(LineSeries, {
        color: styleConfig.tenkanColor,
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: true,
        title: 'Tenkan',
      });
      tenkanSeries.setData(
        enrichedBars
          .filter(b => b.tenkan !== undefined && Number.isFinite(b.tenkan))
          .map(b => ({ time: b.time, value: b.tenkan as number }))
      );
    }

    if (styleConfig.showKijun) {
      const kijunSeries = chart.addSeries(LineSeries, {
        color: styleConfig.kijunColor,
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: true,
        title: 'Kijun',
      });
      kijunSeries.setData(
        enrichedBars
          .filter(b => b.kijun !== undefined && Number.isFinite(b.kijun))
          .map(b => ({ time: b.time, value: b.kijun as number }))
      );
    }

    if (styleConfig.showCloud) {
      const spanASeries = chart.addSeries(LineSeries, {
        color: 'rgba(34, 197, 94, 0.55)',
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        title: 'Span A',
      });
      spanASeries.setData(
        enrichedBars
          .filter(b => b.senkouA !== undefined && Number.isFinite(b.senkouA))
          .map(b => ({ time: b.time, value: b.senkouA as number }))
      );

      const spanBSeries = chart.addSeries(LineSeries, {
        color: 'rgba(239, 68, 68, 0.55)',
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        title: 'Span B',
      });
      spanBSeries.setData(
        enrichedBars
          .filter(b => b.senkouB !== undefined && Number.isFinite(b.senkouB))
          .map(b => ({ time: b.time, value: b.senkouB as number }))
      );
    }

    if (styleConfig.showChikou) {
      const chikouSeries = chart.addSeries(LineSeries, {
        color: 'rgba(168, 85, 247, 0.6)',
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
        title: 'Chikou',
      });
      chikouSeries.setData(
        enrichedBars
          .filter(b => b.chikou !== undefined && Number.isFinite(b.chikou))
          .map(b => ({ time: b.time, value: b.chikou as number }))
      );
    }

    // 4. Volume Histogram & Volume MA(20) in grey — bottom 20% overlay scale
    if (styleConfig.showVolume) {
      const volSeries = chart.addSeries(HistogramSeries, {
        priceFormat: { type: 'volume' },
        priceScaleId: 'volume',
        lastValueVisible: false,
        priceLineVisible: false,
      });
      volSeries.priceScale().applyOptions({
        scaleMargins: { top: 0.78, bottom: 0 },
      });
      volSeries.setData(
        enrichedBars.map(b => ({
          time: b.time,
          value: b.volume,
          color: b.isGreen ? 'rgba(34, 197, 94, 0.35)' : 'rgba(239, 68, 68, 0.35)',
        }))
      );
    }

    if (styleConfig.showVolumeMA) {
      const volMASeries = chart.addSeries(LineSeries, {
        color: styleConfig.volumeMAColor,
        lineWidth: 2,
        priceScaleId: 'volume',
        priceLineVisible: false,
        lastValueVisible: true,
        title: 'Vol MA(20)',
      });
      volMASeries.priceScale().applyOptions({
        scaleMargins: { top: 0.78, bottom: 0 },
      });
      volMASeries.setData(
        enrichedBars
          .filter(b => b.avgVolume20 !== undefined && Number.isFinite(b.avgVolume20) && (b.avgVolume20 as number) > 0)
          .map(b => ({ time: b.time, value: b.avgVolume20 as number }))
      );
    }

    // 5. Logged Position Price Lines (Entry, SL, TP)
    if (showPositions && matchingPositions.length > 0) {
      for (const pos of matchingPositions) {
        const isLong = pos.type === 'LONG';
        const entry = Number(pos.entryPrice);
        const sl = Number(pos.stopLossPrice);
        const tp = Number(pos.takeProfitPrice);
        const qty = Number(pos.quantity);
        const qtyLabel = Number.isFinite(qty) ? (Number.isInteger(qty) ? String(qty) : qty.toFixed(2)) : '';

        if (Number.isFinite(entry) && entry > 0) {
          priceSeries.createPriceLine({
            price: entry,
            color: isLong ? '#38BDF8' : '#FB923C',
            lineWidth: 2,
            lineStyle: LineStyle.Solid,
            axisLabelVisible: true,
            title: `${pos.type} ${qtyLabel} @ ${formatPrice(entry)}`.trim(),
          });
        }

        if (Number.isFinite(sl) && sl > 0) {
          priceSeries.createPriceLine({
            price: sl,
            color: '#F43F5E',
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: pos.stopLossType === 'TRAILING' ? 'TRAIL SL' : 'SL',
          });
        }

        if (Number.isFinite(tp) && tp > 0) {
          priceSeries.createPriceLine({
            price: tp,
            color: '#10B981',
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: 'TP',
          });
        }
      }
    }

    // 6. Strategy Signal, Outlier SL & Entry markers
    if (
      styleConfig.showSignalMarkers ||
      styleConfig.showOutlierMarkers ||
      (showPositions && matchingPositions.length > 0)
    ) {
      const markers: SeriesMarker<Time>[] = [];
      for (const b of enrichedBars) {
        if (styleConfig.showSignalMarkers && b.isBuy) {
          markers.push({
            time: b.time,
            position: 'belowBar',
            color: '#22C55E',
            shape: 'arrowUp',
            text: 'BUY',
          });
        } else if (styleConfig.showSignalMarkers && b.isSell) {
          markers.push({
            time: b.time,
            position: 'aboveBar',
            color: '#EF4444',
            shape: 'arrowDown',
            text: 'SELL',
          });
        }
        if (styleConfig.showOutlierMarkers && b.isRedOutlierSL) {
          markers.push({
            time: b.time,
            position: 'aboveBar',
            color: '#F43F5E',
            shape: 'circle',
            text: 'R-SL',
          });
        }
        if (styleConfig.showOutlierMarkers && b.isGreenOutlierSL) {
          markers.push({
            time: b.time,
            position: 'belowBar',
            color: '#10B981',
            shape: 'circle',
            text: 'G-SL',
          });
        }
      }

      // Add Entry date pin on the nearest bar if entry date matches loaded chart range or calendar day
      if (showPositions && matchingPositions.length > 0 && enrichedBars.length > 0) {
        const minTime = Number(enrichedBars[0].time);
        const maxTime = Number(enrichedBars[enrichedBars.length - 1].time);
        for (const pos of matchingPositions) {
          const entry = Number(pos.entryPrice);
          const entryUnix = parseCandleTimeToUnix(pos.entryDate);
          if (entryUnix === null || !Number.isFinite(entry) || entry <= 0) continue;

          const entryDateKey = String(pos.entryDate || '').slice(0, 10);
          let nearest: EnrichedChartBar | null = null;

          if (entryUnix >= minTime && entryUnix <= maxTime) {
            nearest = enrichedBars[0];
            let bestDiff = Math.abs(Number(nearest.time) - entryUnix);
            for (const b of enrichedBars) {
              const diff = Math.abs(Number(b.time) - entryUnix);
              if (diff < bestDiff) {
                bestDiff = diff;
                nearest = b;
              }
            }
          } else if (/^\d{4}-\d{2}-\d{2}$/.test(entryDateKey)) {
            // Handle timezone offset where entryDate is same calendar day as loaded intraday bars
            nearest = enrichedBars.find(b => toDateKey(Number(b.time)) === entryDateKey) || null;
          }

          if (!nearest) continue;
          markers.push({
            time: nearest.time,
            position: pos.type === 'LONG' ? 'belowBar' : 'aboveBar',
            color: pos.type === 'LONG' ? '#38BDF8' : '#FB923C',
            shape: 'circle',
            text: `${pos.type} @ ${formatPrice(entry)}`,
          });
        }
        markers.sort((a, b) => Number(a.time) - Number(b.time));
      }

      markersPluginRef.current = createSeriesMarkers(priceSeries, markers);
    }

    // Default visible range: zoom smoothly to last ~120 bars so lines & candles look sharp
    if (enrichedBars.length > 0) {
      const visibleCount = Math.min(120, enrichedBars.length);
      chart.timeScale().setVisibleLogicalRange({
        from: Math.max(0, enrichedBars.length - visibleCount),
        to: enrichedBars.length + 3,
      });
    }

    // Crosshair hover readout
    chart.subscribeCrosshairMove(param => {
      if (!param.time || typeof param.time !== 'number') {
        setHoverBar(null);
        return;
      }
      const matched = barsByTimeRef.current.get(param.time) || null;
      setHoverBar(matched);
    });

    // ResizeObserver for seamless responsive sizing
    const resizeObserver = new ResizeObserver(entries => {
      for (const entry of entries) {
        const { width, height: h } = entry.contentRect;
        if (width > 0 && h > 0 && chartRef.current) {
          chartRef.current.applyOptions({ width: Math.floor(width), height: Math.floor(h) });
        }
      }
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      chart.remove();
      chartRef.current = null;
      priceSeriesRef.current = null;
      markersPluginRef.current = null;
    };
  }, [enrichedBars, styleConfig, interval, matchingPositions]);

  const activeBar = hoverBar || (enrichedBars.length > 0 ? enrichedBars[enrichedBars.length - 1] : null);

  const updateStyle = <K extends keyof StrategyChartStyleConfig>(key: K, value: StrategyChartStyleConfig[K]) => {
    setStyleConfig(prev => ({ ...prev, [key]: value }));
  };

  return (
    <div
      className={`w-full rounded-xl overflow-hidden bg-[#0B0E14] border border-slate-800 shadow-xl flex flex-col relative min-h-[380px] ${className}`}
      style={{ height: effectiveHeight }}
    >
      {/* Top Legend & Style Controls Bar */}
      <div className="px-3 py-2 bg-[#11161F] border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono shrink-0 z-20">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-bold text-white text-xs">
            {symbol.toUpperCase()} · {formatIntervalLabel(interval)}
          </span>
          {activeBar && (
            <>
              <span className="text-slate-400">
                O:<span className="text-slate-100 ml-0.5">{formatPrice(activeBar.open)}</span>{' '}
                H:<span className="text-slate-100 ml-0.5">{formatPrice(activeBar.high)}</span>{' '}
                L:<span className="text-slate-100 ml-0.5">{formatPrice(activeBar.low)}</span>{' '}
                C:
                <span className={`ml-0.5 font-bold ${activeBar.isGreen ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {formatPrice(activeBar.close)}
                </span>
              </span>

              <span className="flex items-center gap-2">
                {styleConfig.showTenkan && (
                  <span style={{ color: styleConfig.tenkanColor }}>T:{formatPrice(activeBar.tenkan)}</span>
                )}
                {styleConfig.showKijun && (
                  <span style={{ color: styleConfig.kijunColor }}>K:{formatPrice(activeBar.kijun)}</span>
                )}
                {styleConfig.showBBBasis && (
                  <span style={{ color: styleConfig.bbBasisColor }}>Mid:{formatPrice(activeBar.middleBB)}</span>
                )}
                {styleConfig.showBBBands && (
                  <span style={{ color: styleConfig.bbBandColor }}>
                    BB:{formatPrice(activeBar.lowerBB)}–{formatPrice(activeBar.upperBB)}
                  </span>
                )}
                {styleConfig.showVolumeMA && (
                  <span style={{ color: styleConfig.volumeMAColor }}>
                    Vol:{formatCompactVol(activeBar.volume)} / MA20:{formatCompactVol(activeBar.avgVolume20)}
                  </span>
                )}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => loadCandles(true)}
            disabled={isLoading}
            title="Refresh candles"
            className="p-1.5 rounded bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 transition-colors disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin text-amber-400' : ''}`} />
          </button>
          <button
            onClick={() => setShowSettings(s => !s)}
            className={`px-2 py-1 rounded border text-[11px] font-semibold flex items-center gap-1 transition-colors ${
              showSettings
                ? 'bg-amber-500 text-slate-950 border-amber-400'
                : 'bg-slate-900 hover:bg-slate-800 text-slate-200 border-slate-700'
            }`}
          >
            <SlidersHorizontal className="w-3 h-3" />
            <span>Line Settings</span>
          </button>
        </div>
      </div>

      {/* Logged Position Summary Strip (when symbol has open position(s)) */}
      {styleConfig.showPositionLines !== false && matchingPositions.length > 0 && (
        <div className="px-3 py-1.5 bg-[#0F172A] border-b border-slate-800 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono shrink-0 z-10">
          {matchingPositions.map(pos => {
            const isLong = pos.type === 'LONG';
            const lastBarClose = enrichedBars.length > 0 ? enrichedBars[enrichedBars.length - 1].close : pos.currentPrice;
            const livePrice = Number.isFinite(pos.currentPrice) && pos.currentPrice > 0 ? pos.currentPrice : lastBarClose;
            const diff = isLong ? livePrice - pos.entryPrice : pos.entryPrice - livePrice;
            const pnlDollars = diff * pos.quantity;
            const pnlPct = pos.entryPrice > 0 ? (diff / pos.entryPrice) * 100 : 0;
            const isProfit = pnlDollars >= 0;
            return (
              <div key={pos.id} className="flex flex-wrap items-center gap-2">
                <span
                  className={`px-1.5 py-0.5 rounded font-bold text-[10px] border ${
                    isLong
                      ? 'bg-sky-500/15 text-sky-300 border-sky-500/40'
                      : 'bg-orange-500/15 text-orange-300 border-orange-500/40'
                  }`}
                >
                  {pos.type} {Number.isInteger(pos.quantity) ? pos.quantity : pos.quantity.toFixed(2)}
                </span>
                <span className="text-sky-300">
                  Entry: <strong className="text-white">{formatPrice(pos.entryPrice)}</strong>
                </span>
                {pos.stopLossPrice > 0 && (
                  <span className="text-rose-400">
                    SL: <strong>{formatPrice(pos.stopLossPrice)}</strong>
                  </span>
                )}
                {pos.takeProfitPrice > 0 && (
                  <span className="text-emerald-400">
                    TP: <strong>{formatPrice(pos.takeProfitPrice)}</strong>
                  </span>
                )}
                <span className={`font-bold ${isProfit ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {isProfit ? '+' : '-'}${Math.abs(pnlDollars).toFixed(2)} ({isProfit ? '+' : ''}
                  {pnlPct.toFixed(2)}%)
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* Collapsible Persistent Style Settings Drawer */}
      {showSettings && (
        <div className="absolute top-11 right-3 z-30 w-72 bg-[#161B22] border border-slate-700 rounded-xl shadow-2xl p-3.5 space-y-3 text-xs text-slate-200">
          <div className="flex items-center justify-between border-b border-slate-800 pb-2">
            <span className="font-bold text-white">Persistent Line Settings</span>
            <button onClick={() => setShowSettings(false)} className="text-slate-400 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Ichimoku */}
          <div className="space-y-1.5">
            <span className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">Ichimoku (9,26,52,26)</span>
            <label className="flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={styleConfig.showTenkan}
                  onChange={e => updateStyle('showTenkan', e.target.checked)}
                />
                Tenkan-sen
              </span>
              <input
                type="color"
                value={styleConfig.tenkanColor}
                onChange={e => updateStyle('tenkanColor', e.target.value)}
                className="w-6 h-5 rounded border border-slate-700 bg-transparent cursor-pointer"
              />
            </label>
            <label className="flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={styleConfig.showKijun}
                  onChange={e => updateStyle('showKijun', e.target.checked)}
                />
                Kijun-sen
              </span>
              <input
                type="color"
                value={styleConfig.kijunColor}
                onChange={e => updateStyle('kijunColor', e.target.value)}
                className="w-6 h-5 rounded border border-slate-700 bg-transparent cursor-pointer"
              />
            </label>
            <div className="flex items-center gap-3 text-[11px] text-slate-400">
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={styleConfig.showCloud}
                  onChange={e => updateStyle('showCloud', e.target.checked)}
                />
                Show Spans/Cloud
              </label>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={styleConfig.showChikou}
                  onChange={e => updateStyle('showChikou', e.target.checked)}
                />
                Show Lagging
              </label>
            </div>
          </div>

          {/* Bollinger Bands */}
          <div className="space-y-1.5 pt-2 border-t border-slate-800">
            <span className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">Bollinger Bands (20,2)</span>
            <label className="flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={styleConfig.showBBBasis}
                  onChange={e => updateStyle('showBBBasis', e.target.checked)}
                />
                Basis (Mid)
              </span>
              <input
                type="color"
                value={styleConfig.bbBasisColor}
                onChange={e => updateStyle('bbBasisColor', e.target.value)}
                className="w-6 h-5 rounded border border-slate-700 bg-transparent cursor-pointer"
              />
            </label>
            <label className="flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={styleConfig.showBBBands}
                  onChange={e => updateStyle('showBBBands', e.target.checked)}
                />
                Upper &amp; Lower
              </span>
              <input
                type="color"
                value={styleConfig.bbBandColor}
                onChange={e => updateStyle('bbBandColor', e.target.value)}
                className="w-6 h-5 rounded border border-slate-700 bg-transparent cursor-pointer"
              />
            </label>
          </div>

          {/* Volume */}
          <div className="space-y-1.5 pt-2 border-t border-slate-800">
            <span className="text-[10px] uppercase tracking-wider text-slate-400 font-bold">Volume MA(20)</span>
            <label className="flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={styleConfig.showVolumeMA}
                  onChange={e => updateStyle('showVolumeMA', e.target.checked)}
                />
                Show Vol MA(20)
              </span>
              <input
                type="color"
                value={styleConfig.volumeMAColor}
                onChange={e => updateStyle('volumeMAColor', e.target.value)}
                className="w-6 h-5 rounded border border-slate-700 bg-transparent cursor-pointer"
              />
            </label>
            <label className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <input
                type="checkbox"
                checked={styleConfig.showVolume}
                onChange={e => updateStyle('showVolume', e.target.checked)}
              />
              Show Volume Bars
            </label>
          </div>

          {/* Chart Type, Colors & Markers */}
          <div className="space-y-1.5 pt-2 border-t border-slate-800">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-slate-400">Type:</span>
              <div className="flex gap-1">
                <button
                  onClick={() => updateStyle('chartType', 'bars')}
                  className={`px-2 py-0.5 rounded border ${
                    (styleConfig.chartType ?? 'bars') === 'bars'
                      ? 'bg-amber-500 text-slate-950 border-amber-400 font-bold'
                      : 'bg-slate-900 text-slate-400 border-slate-700'
                  }`}
                >
                  Bars
                </button>
                <button
                  onClick={() => updateStyle('chartType', 'candles')}
                  className={`px-2 py-0.5 rounded border ${
                    styleConfig.chartType === 'candles'
                      ? 'bg-amber-500 text-slate-950 border-amber-400 font-bold'
                      : 'bg-slate-900 text-slate-400 border-slate-700'
                  }`}
                >
                  Candles
                </button>
              </div>
            </div>
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-slate-400">Colors:</span>
              <div className="flex gap-1">
                <button
                  onClick={() => updateStyle('candleTheme', 'monochrome')}
                  className={`px-2 py-0.5 rounded border ${
                    styleConfig.candleTheme === 'monochrome'
                      ? 'bg-slate-200 text-slate-950 border-white font-bold'
                      : 'bg-slate-900 text-slate-400 border-slate-700'
                  }`}
                >
                  Grey
                </button>
                <button
                  onClick={() => updateStyle('candleTheme', 'classic')}
                  className={`px-2 py-0.5 rounded border ${
                    styleConfig.candleTheme === 'classic'
                      ? 'bg-emerald-500 text-slate-950 border-emerald-400 font-bold'
                      : 'bg-slate-900 text-slate-400 border-slate-700'
                  }`}
                >
                  G / R
                </button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={styleConfig.showSignalMarkers}
                  onChange={e => updateStyle('showSignalMarkers', e.target.checked)}
                />
                BUY/SELL Pins
              </label>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={styleConfig.showOutlierMarkers}
                  onChange={e => updateStyle('showOutlierMarkers', e.target.checked)}
                />
                Outlier SL Pins
              </label>
              <label className="flex items-center gap-1 text-sky-300">
                <input
                  type="checkbox"
                  checked={styleConfig.showPositionLines !== false}
                  onChange={e => updateStyle('showPositionLines', e.target.checked)}
                />
                Open Position Lines (Entry/SL/TP)
              </label>
            </div>
          </div>

          <button
            onClick={() => setStyleConfig(DEFAULT_STRATEGY_CHART_STYLE)}
            className="w-full py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px] font-semibold flex items-center justify-center gap-1"
          >
            <RotateCcw className="w-3 h-3" /> Reset to Strategy Preset
          </button>
        </div>
      )}

      {/* Canvas Container */}
      <div className="flex-1 w-full relative min-h-[300px]">
        {isLoading && enrichedBars.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center text-slate-400 font-mono text-xs z-10 pointer-events-none bg-[#0B0E14]">
            Loading {symbol.toUpperCase()} {formatIntervalLabel(interval)} candles...
          </div>
        )}
        {!isLoading && enrichedBars.length === 0 && (
          <div className="absolute inset-0 flex items-center justify-center text-slate-400 font-mono text-xs z-10 bg-[#0B0E14]">
            No candle data available yet for {symbol.toUpperCase()} ({formatIntervalLabel(interval)}). Click refresh to retry.
          </div>
        )}
        <div ref={chartContainerRef} className="w-full h-full" />
      </div>
    </div>
  );
};
