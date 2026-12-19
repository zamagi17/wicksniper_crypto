import fs from 'fs';
import path from 'path';
import { ActivePosition, BotConfig, BtcTrendSnapshot, BtcTrendStatus, ClosedTrade, EngineStatus, GridLayer, MarketSnapshot, PendingSignalWatchlistItem, PlannedSimLayer, PostExitSnapshot, ScheduleStatus, SmartMoneyConfig, SmartMoneyFlowStatus, SmartMoneySignal, SpikeAlert, SpikeFilterCheck, SpikeSimResult, SymbolAnalysisResult, TradingScheduleConfig, DailySnapshot, CoinPerformanceRecord } from '../types';
import { binanceFutures } from './binance';
import { SpikeScanner } from './scanner';
import { SmartMoneyScanner } from './smartMoneyScanner';
import { logger, userLogContext } from './logger';
import { db } from './db';
import { telegram } from './telegram';
import { Candle } from './dataFetcher';
import { isBottomRejectionCandle } from './backtester';

function formatCryptoPrice(val: number): string {
  if (!val || isNaN(val)) return '0.00';
  const abs = Math.abs(val);
  if (abs < 0.00001) return val.toFixed(8);
  if (abs < 0.001) return val.toFixed(7);
  if (abs < 0.1) return val.toFixed(6);
  if (abs < 1) return val.toFixed(5);
  if (abs < 10) return val.toFixed(4);
  if (abs < 100) return val.toFixed(3);
  return val.toFixed(2);
}

/**
 * Menghitung Relative Strength Index (RSI) periode 14 standar.
 */
export function calculateRsi(closes: number[], period: number = 14): number | undefined {
  if (!closes || closes.length < period + 1) return undefined;

  let gains = 0;
  let losses = 0;

  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }

  let avgGain = gains / period;
  let avgLoss = losses / period;

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;

    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }

  if (avgLoss === 0 && avgGain === 0) return 50;
  if (avgLoss === 0) return 100;
  if (avgGain === 0) return 0;

  const rs = avgGain / avgLoss;
  const rsi = 100 - 100 / (1 + rs);
  return Math.round(rsi * 10) / 10;
}

export function calculateEma(closes: number[], period: number): number | undefined {
  if (!closes || closes.length === 0 || period <= 0 || closes.length < period) return undefined;
  const multiplier = 2 / (period + 1);
  let ema = closes[0];
  for (let i = 1; i < closes.length; i++) {
    ema = (closes[i] - ema) * multiplier + ema;
  }
  return ema;
}

export function calculateAtr(candles: Candle[], period: number = 14): number | undefined {
  if (!Array.isArray(candles) || candles.length <= period) return undefined;

  const trValues: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const prev = candles[i - 1];
    const curr = candles[i];
    const tr = Math.max(
      curr.high - curr.low,
      Math.abs(curr.high - prev.close),
      Math.abs(curr.low - prev.close)
    );
    trValues.push(tr);
  }

  if (trValues.length < period) return undefined;

  let atr = trValues.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  for (let i = period; i < trValues.length; i++) {
    atr = (atr * (period - 1) + trValues[i]) / period;
  }

  return atr;
}

/**
 * Menghitung persentase jarak kumulatif dari harga entry awal untuk layer ke-i.
 * Jika progressive spacing aktif, jarak antar-layer akan melebar secara bertahap:
 * - Layer 1: baseSpacing * 0.70 (scalping awal rapat)
 * - Layer 2: baseSpacing * 0.85
 * - Layer 3: baseSpacing * 1.00 (jarak normal)
 * - Layer 4: baseSpacing * 1.15
 * - Layer 5: baseSpacing * 1.30
 * - Layer 6: baseSpacing * 1.45
 * - Layer 7+: baseSpacing * 1.60 (benteng flash dump)
 */
export function calculateLayerCumulativeDistancePct(
  layerIndex: number,
  baseSpacingPct: number,
  isProgressive: boolean = false
): number {
  if (layerIndex <= 0) return 0;
  if (!isProgressive) {
    return layerIndex * baseSpacingPct;
  }
  let cumulative = 0;
  for (let k = 1; k <= layerIndex; k++) {
    const factor = Math.min(1.6, 0.70 + (k - 1) * 0.15);
    cumulative += baseSpacingPct * factor;
  }
  return parseFloat(cumulative.toFixed(4));
}

export interface CachedMarketIndicators {
  rsi1m?: number;
  vol1mUsdt?: number;
  avgVol1mUsdt?: number;
  volRatio?: number;
  fundingRatePct?: number;
  openInterestUsdt?: number;
  candle1m?: { open: number; openTime: number; fetchedAt: number };
}

// Single-Flight & Shared Market Indicators Cache (Sinkron antar Admin & RND, hemat kuota REST API Binance)
const sharedMarketIndicatorCache = new Map<string, { timestamp: number; data: CachedMarketIndicators }>();
const sharedMarketIndicatorInFlight = new Map<string, Promise<CachedMarketIndicators>>();

export class WickSniperEngine {
  private config: BotConfig;
  private configPath: string;
  private isRunning: boolean = false;
  private scanner: SpikeScanner;
  private smartMoneyScanner: SmartMoneyScanner;
  private virtualBalance: number = 1000;
  private activePositions: Map<string, ActivePosition> = new Map();
  private deployingSymbols: Set<string> = new Set(); // Kunci slot konkurensi (Anti-Race Condition lonjakan bersamaan)
  private symbolConsecutiveLosses: Map<string, number> = new Map(); // Pelacak kekalahan beruntun per simbol
  private priceMomentum: Map<string, { price: number; time: number }[]> = new Map();
  private closingSymbols: Set<string> = new Set();
  private partialTpInFlight: Set<string> = new Set();
  private ladderStepInFlight: Set<string> = new Set();
  private syncingTpSymbols: Set<string> = new Set();
  private pyramidingSymbols: Set<string> = new Set();
  private deployingQueueSymbols: Set<string> = new Set();
  private lastPyramidingAt: Map<string, number> = new Map();
  private orderAudit: Map<string, { lastEvent: string; lastTs: number; status: string }> = new Map();
  private closedTrades: ClosedTrade[] = [];
  private antiMartingaleLadderState: boolean = false;
  private dailySnapshots: DailySnapshot[] = [];
  private cachedDbStats: {
    totalTrades: number;
    totalWins: number;
    accumulatedPnl: number;
    winRate: number;
    dailyTrades: number;
    dailyWinsCount: number;
    dailyLossesCount: number;
    dailyWinRate: number;
    dailyPnl: number;
  } | null = null;
  private spikesDetectedToday: number = 0;
  private totalSpikesCount: number = 0;
  private lastResetDateWib: string = '';
  private statusListeners: ((status: EngineStatus) => void)[] = [];
  private configListeners: ((config: BotConfig) => void)[] = [];
  private lastSyncedConfigJson: string = '';
  private tickInterval: NodeJS.Timeout | null = null;
  private disposers: (() => void)[] = [];
  private isDisposed: boolean = false;
  private realBalance: number = 0;
  private liveAvailableBalance: number = 0;
  private lastWeightWarnAt: number = 0;
  private lastHeartbeatAt: number = Date.now();
  private lastRadarPulseAt: number = Date.now();
  private lastAutoBlacklistRefreshAt: number = Date.now();
  private lastAutoTuneAnalysisAt: number = Date.now();
  private lastQuotaWarnAt: number = 0;
  private candle1mCache: Map<string, { open: number; openTime: number; fetchedAt: number }> = new Map();
  private activeSimSpikes: Map<string, SpikeAlert> = new Map();
  private lastBtcTrendStatus: BtcTrendStatus | null = null;
  private pendingSignals: Map<string, PendingSignalWatchlistItem> = new Map();
  private macroCutLossCooldownUntil: { LONG?: number; SHORT?: number } = {};

  public getDefaultTradingScheduleConfig(): TradingScheduleConfig {
    return {
      enabled: true,
      blockWeekends: true,
      fridayCutoffTime: '23:00',
      sundayNightOpen: false,
      sundayNightStartTime: '22:00',
      primeTime1Enabled: true,
      primeTime1Start: '14:30',
      primeTime1End: '17:00',
      primeTime1Name: 'Prime Time 1 (Sore - Sesi London)',
      primeTime2Enabled: true,
      primeTime2Start: '19:30',
      primeTime2End: '23:30',
      primeTime2Name: 'Prime Time 2 (Malam - Utama NY Open)',
      primeTime3Enabled: true,
      primeTime3Start: '07:00',
      primeTime3End: '09:30',
      primeTime3Name: 'Prime Time 3 (Pagi - Sesi Asia)',
    };
  }

  public getDefaultSmartMoneyConfig(): SmartMoneyConfig {
    return {
      enabled: true,
      mode: 'STANDALONE',
      direction: 'BOTH',
      period: '5m',
      thresholdShortRatio: 0.60,
      thresholdLongRatio: 0.60,
      retailTrapFilter: true,
      retailTrapFilterShort: false,
      retailTrapFilterLong: false,
      retailTrapThresholdShort: 50,
      retailTrapThresholdLong: 50,
      rsiFilterEnabled: true,
      minRsiShort: 48,
      maxRsiShort: 65,
      maxRsiLong: 62,
      fundingRateFilterEnabled: true,
      minFundingRatePct: -0.02,
      maxFundingRatePct: 0.10,
      whaleDistanceFilterEnabled: true,
      maxWhaleDistancePct: 1.5,
      whaleHealthFilterEnabled: true,
      minWhaleWinratePct: 50,
      maxWhaleAdverseLossPct: 0.8,
      pullbackConfirmationEnabled: true,
      pullbackMinPct: 0.3,
      pullbackMaxWaitSeconds: 12,
      executionMode: 'TWO_STAGE_PULLBACK',
      pullbackTargetAnchor: 'WHALE_VWAP_OR_ATR',
      whaleMaxPremiumPct: 0.15,
      atrPullbackMultiplier: 0.4,
      reboundThresholdPct: 0.15,
      signalTtlMinutes: 30,
      invalidationThresholdPct: 1.2,
      entryLayers: 1,
      layerSpacingPct: 0.8,
      maxTotalMarginPerCoin: 50,
      gridEmergencySlBufferPct: 3.0,
      ladderExitEnabled: true,
      ladderSteps: 4,
      martingaleMultiplier: 1.10,
      martingaleMaxCap: 1.5,
      min24hRangeFilterEnabled: false,
      min24hRangePct: 12.0,
      min24hChangeFilterEnabled: false,
      min24hChangePct: 7.0,
      rvolFilterEnabled: false,
      minRvolMultiplier: 1.5,
      marginUsdt: 5.0,
      leverage: 5,
      takeProfitPct: 1.0,
      trailingTpEnabled: false, // Default false agar Take Profit dipasang sebagai Limit Order Maker langsung di Binance (0.02% Fee)!
      trailingCallbackPct: 0.3,
      stopLossPct: 2.5,
      structuralSlEnabled: true,
      structuralSlBufferPct: 0.3,
      cooldownMinutes: 30,
      maxConcurrentPositions: 3,
      scanIntervalSeconds: 30,
      maxHoldHours: 8,
      atrFilterEnabled: true,
      atrTimeframe: '15m',
      atrPeriod: 14,
      minAtrPct: 0.8,
      maxAtrPct: 3.0,
      atrDynamicSlTpEnabled: true,
      atrSlMultiplier: 2.0,
      maxStopLossPct: 2.5,
      atrTpMultiplier: 1.0,
      autoBepEnabled: true,
      atrBepTriggerMultiplier: 0.6,
      autoBepBufferPct: 0.3,
      signalDriver: 'SMART_TRADER',
      minWhaleRatio: 30,
      minWhaleRatioLong: 10,
      minWhaleRatioShort: 70,
      smartTraderFilterEnabled: true,
      smartTraderMinRatio: 30,
      entryOrderType: 'LIMIT', // Default LIMIT Maker (0.02% Fee)
      limitWaitSeconds: 15,
      emaFilterEnabled: false,
      emaTimeframe: '15m',
      emaPeriod: 50,
      minEmaDistancePct: 1.0,
      maxEmaDistancePct: 5.0,
      btcTrendFilterEnabled: true,
      btcTrendTimeframe: '1h',
      btcTrendEmaPeriod: 50,
      btcDropThresholdPct: 1.0,
      btcTrendDeadbandPct: 0.25,
      btcTrendInheritSideways: true,
      lowVolumeAdaptiveEnabled: true,
      lowVolumeThresholdUsdt: 20_000_000,
      lowVolumeMarginDivisor: 2,
      lowVolumeSlMultiplier: 2.0,
      lowVolumeTpMultiplier: 1.0,
      lowVolumeSlTpMultiplier: 2.0,
    };
  }

  public readonly userId: string;

  constructor(configPath: string, userId: string = 'admin', initialConfig?: BotConfig, initialBalance?: number) {
    this.userId = userId || 'admin';
    this.configPath = configPath;
    this.config = initialConfig || this.loadConfig();
    if (this.userId !== 'admin') {
      this.config.tradingMode = 'PAPER'; // R&D profiles are always virtual paper trading
    }
    this.virtualBalance = initialBalance !== undefined ? initialBalance : (this.config.paperTrading?.initialVirtualBalance || 1000);
    this.scanner = new SpikeScanner(this.config.scanner, this.userId);
    this.smartMoneyScanner = new SmartMoneyScanner(this.config.smartMoney || this.getDefaultSmartMoneyConfig(), this.config.scanner);
    if (this.userId === 'admin') {
      telegram.updateConfig(this.config.telegram);
      if (this.config.apiKey && this.config.apiSecret) {
        binanceFutures.configure(this.config.apiKey, this.config.apiSecret, this.config.isTestnet);
      }
    }
    this.initListeners();
    this.updateBtcTrendStatus().catch(() => {});
    if (this.config.tradingMode === 'LIVE' && this.userId === 'admin') {
      setTimeout(() => {
        this.syncLiveBalance().then(() => this.broadcastStatus()).catch(() => { });
      }, 1500);
    }
  }

  public getUserId(): string {
    return this.userId;
  }

  private syncRealtimeWatchSymbols(): void {
    const syms = new Set<string>(this.activePositions.keys());
    for (const s of this.pendingSignals.keys()) syms.add(s);
    binanceFutures.updateRealtimeWatchSymbols(this.userId, Array.from(syms));
  }

  private async persistState(): Promise<void> {
    this.syncRealtimeWatchSymbols();
    await db.saveState(this.virtualBalance, Array.from(this.activePositions.values()), this.spikesDetectedToday, this.userId).catch(() => {});
  }

  private loadConfig(): BotConfig {
    try {
      if (fs.existsSync(this.configPath)) {
        const raw = fs.readFileSync(this.configPath, 'utf-8');
        return JSON.parse(raw);
      }
    } catch (e: any) {
      console.error('Gagal memuat config:', e.message);
    }
    return {
      tradingMode: 'PAPER',
      apiKey: '',
      apiSecret: '',
      isTestnet: false,
      leverage: 5,
      marginType: 'CROSSED',
      scanner: {
        enabled: true,
        spikeLookbackSeconds: 20,
        spikeMinPercent: 2.0,
        volumeSpikeMultiplier: 2.0,
        minPriceUsdt: 0.005,
        maxPriceUsdt: 2000,
        excludeSymbols: ['USDCUSDT', 'FDUSDUSDT', 'BTCUSDT', 'ETHUSDT'],
        cooldownMinutes: 20,
        pollingIntervalMs: 1000,
        upperWickPullbackEnabled: false,
        upperWickPullbackMinPct: 0.3,
        upperWickPullbackMaxWaitSeconds: 5,
        min24hVolumeUsdt: 1500000,
        max24hChangePct: 0,
        min24hChangePct: -20,
        fundingRateFilterEnabled: true,
        minFundingRatePct: -0.10,
        maxFundingRatePct: 0,
        maxSpreadPct: 0.25,
        minRsi1m: 30,
        minRsiCooldownMinutes: 10,
        maxRsi1m: 0,
        maxRsiCooldownMinutes: 10,
        smartTraderFilterEnabled: true,
        smartTraderMinLongPct: 55,
        smartTraderBlockIfUnavailable: true,
        smartTraderCooldownMinutes: 5,
        minVolRatio: 0,
        minVolRatioCooldownMinutes: 5,
        maxVolRatio: 20,
        maxVolRatioCooldownMinutes: 10,
        emaTrendFilterEnabled: false,
        emaTrendFastPeriod: 9,
        emaTrendSlowPeriod: 21,
        tradeQualityScoringEnabled: false,
        tradeQualityThreshold: 60,
        exhaustionModeEnabled: false,
        exhaustionMin24hChangePct: 30,
        exhaustionMin24hVolumeUsdt: 30000000,
        exhaustionTimeframe: '2m',
        exhaustionMaPeriod: 7,
        exhaustionMinDeviationPct: 6.0,
        exhaustionMinCandleRangePct: 5.0,
        exhaustionMinVolMultiplier: 2.0,
      },
      grid: {
        maxConcurrentCoins: 2,
        totalLayers: 25,
        layerSpacingPct: 1.2,
        marginPerLayerUsdt: 3.0,
        martingaleMultiplier: 1.1,
        maxTotalMarginPerCoin: 50.0,
        sizingType: 'GEOMETRIC',
        arithmeticStepPct: 25,
        maxMarginPerLayerCap: 55,
        deployAllLayersAtOnce: false,
        minLayerFillDelaySeconds: 10,
      },
      exit: {
        takeProfitPct: 1.0,
        takeProfit2Pct: 2.2,
        trailingTpEnabled: false,
        trailingCallbackPct: 0.4,
        hardStopLossPct: 4.5,
        atrDynamicSlTpEnabled: false,
        atrPeriod: 14,
        atrSlMultiplier: 2.0,
        atrTpMultiplier: 1.0,
        atrDeferHardStopBeforeLastLayer: true,
        atrMinLayersToProtect: 0,
        gridEmergencySlBufferPct: 2.5,
        trailingSlEnabled: false,
        trailingSlMaxReturnRatio: 2.5,
        trailingSlTiers: [
          { filledLayerMin: 0, percentOfBase: 1.0 },
          { filledLayerMin: 1, percentOfBase: 0.8 },
          { filledLayerMin: 3, percentOfBase: 0.6 },
          { filledLayerMin: 5, percentOfBase: 0.3 },
        ],
        maxHoldMinutes: 60,
        earlyExitMomentumEnabled: false,
        earlyExitMinBullishCandles: 5,
        earlyExitMinRisePct: 1.5,
        earlyExitCooldownMinutes: 60,
        earlyExitMinLayersPct: 60,
        earlyExitMinLossSlPct: 60,
        hardStopCooldownMinutes: 180,
        partialTpEnabled: false,
        partialTpRatio: 0.7,
        bepDefenseEnabled: true,
        bepFinalLayerEnabled: true,
        bepMaxLayersTrigger: 0,
        bepFastFillEnabled: true,
        bepFastFillSeconds: 120,
        bepFastFillMinLayers: 0,
        bepBufferPct: 0.08,
        bepCooldownMinutes: 15,
        extendHoldOnRedCandleEnabled: true,
        extendHoldSeconds: 30,
        maxHoldExtensions: 6,
        portfolioTpEnabled: true,
        portfolioTpTargetPct: 10.0,
        portfolioTpMinProfitPct: 0.5,
        trendShiftExitEnabled: true,
        trendShiftMinProfitPct: 0.5,
        trendShiftCloseOnLoss: true,
        trendShiftBtcDeltaPct: 0.5,
        trendShiftCooldownMinutes: 45,
      },
      paperTrading: {
        initialVirtualBalance: 245.0,
      },
      telegram: {
        enabled: false,
        botToken: '',
        chatId: '',
        notifyOnNewOrder: true,
        notifyOnLayerFill: false,
        notifyOnClose: true,
      },
      triggerStrategy: 'SMART_MONEY',
      smartMoney: {
        enabled: true,
        mode: 'STANDALONE',
        direction: 'BOTH',
        period: '5m',
        thresholdShortRatio: 0.60,
        thresholdLongRatio: 0.60,
        retailTrapFilter: true,
        retailTrapFilterShort: false,
        retailTrapFilterLong: false,
        retailTrapThresholdShort: 50,
        retailTrapThresholdLong: 50,
        pullbackMinPct: 0.5,
        pullbackMaxWaitSeconds: 15,
        executionMode: 'TWO_STAGE_PULLBACK',
        pullbackTargetAnchor: 'WHALE_VWAP_OR_ATR',
        whaleMaxPremiumPct: 0.15,
        atrPullbackMultiplier: 0.4,
        reboundThresholdPct: 0.15,
        signalTtlMinutes: 30,
        invalidationThresholdPct: 1.2,
        entryLayers: 1,
        layerSpacingPct: 0.8,
        progressiveSpacingEnabled: false,
        maxTotalMarginPerCoin: 50,
        gridEmergencySlBufferPct: 3.0,
        ladderExitEnabled: true,
        ladderSteps: 4,
        martingaleMultiplier: 1.10,
        martingaleMaxCap: 1.5,
        min24hRangeFilterEnabled: false,
        min24hRangePct: 12.0,
        min24hChangeFilterEnabled: false,
        min24hChangePct: 7.0,
        rvolFilterEnabled: false,
        minRvolMultiplier: 1.5,
        marginUsdt: 5.0,
        leverage: 5,
        takeProfitPct: 1.5,
        trailingTpEnabled: true,
        trailingCallbackPct: 0.3,
        stopLossPct: 3.0,
        cooldownMinutes: 30,
        scanIntervalSeconds: 30,
      },
      schedule: this.getDefaultTradingScheduleConfig(),
      security: {
        password: 'admin123',
      },
      server: {
        port: 3005,
      },
    };
  }

  public async saveConfig(newConfig: Partial<BotConfig>): Promise<BotConfig> {
    const oldBalance = this.config.paperTrading?.initialVirtualBalance;
    this.config = {
      ...this.config,
      ...newConfig,
      triggerStrategy: newConfig.triggerStrategy !== undefined ? newConfig.triggerStrategy : (this.config.triggerStrategy || 'SMART_MONEY'),
      smartMoney: newConfig.smartMoney !== undefined
        ? { ...(this.config.smartMoney || this.getDefaultSmartMoneyConfig()), ...(newConfig.smartMoney || {}) }
        : this.config.smartMoney,
      exit: { ...this.config.exit, ...(newConfig.exit || {}) },
      scanner: { ...this.config.scanner, ...(newConfig.scanner || {}) },
      grid: { ...this.config.grid, ...(newConfig.grid || {}) },
      telegram: { ...this.config.telegram, ...(newConfig.telegram || {}) },
      momentumLong: newConfig.momentumLong !== undefined
        ? { ...(this.config.momentumLong || { enabled: false }), ...(newConfig.momentumLong || {}) }
        : this.config.momentumLong,
      schedule: newConfig.schedule !== undefined
        ? { ...(this.config.schedule || this.getDefaultTradingScheduleConfig()), ...(newConfig.schedule || {}) }
        : this.config.schedule,
      security: { ...this.config.security, ...(newConfig.security || {}) },
    };
    if (this.userId !== 'admin') {
      this.config.tradingMode = 'PAPER';
      this.config.apiKey = '';
      this.config.apiSecret = '';
      this.config.telegram = { enabled: false, botToken: '', chatId: '' };
      this.config.security = { password: '' };
    }
    this.scanner.updateConfig(this.config.scanner);
    if (this.config.smartMoney) {
      this.smartMoneyScanner.updateConfig(this.config.smartMoney, this.config.scanner);
    }
    this.syncScannerLifecycle();
    this.updateAntiMartingaleLadderState();
    if (this.userId === 'admin') {
      if (this.config.telegram) {
        telegram.updateConfig(this.config.telegram);
      }
      if (this.config.apiKey && this.config.apiSecret) {
        binanceFutures.configure(this.config.apiKey, this.config.apiSecret, this.config.isTestnet);
      }
    }
    if (this.isRunning) {
      binanceFutures.startTickerWebSocket(this.config.scanner.dataSource, this.config.scanner.pollingIntervalMs).catch(() => {});
    }
    if (
      newConfig.paperTrading?.initialVirtualBalance !== undefined &&
      newConfig.paperTrading.initialVirtualBalance !== oldBalance
    ) {
      this.virtualBalance = newConfig.paperTrading.initialVirtualBalance;
      await this.persistState();
      logger.log('INFO', `💰 Saldo Paper Trading disesuaikan ke $${this.virtualBalance.toFixed(2)} USDT.`);
    }

    if (this.userId !== 'admin') {
      await db.updateUser(this.userId, {
        config: this.config,
        virtualBalance: this.virtualBalance,
      }).catch(() => {});
      logger.log('INFO', `⚙️ [${this.userId}] Konfigurasi R&D profil berhasil disimpan.`);
    } else {
      try {
        fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), 'utf-8');
        logger.log('INFO', '⚙️ Konfigurasi Wick Sniper berhasil diperbarui.');
      } catch (e: any) {
        logger.log('ERROR', `Gagal menyimpan konfigurasi: ${e.message}`);
      }
      await db.saveConfig(this.config).catch(() => { });
      await db.updateUser('admin', { config: this.config, virtualBalance: this.virtualBalance }).catch(() => {});
    }

    const reloadedDb = this.userId === 'admin' ? await db.loadConfig().catch(() => null) : null;
    this.lastSyncedConfigJson = reloadedDb ? JSON.stringify(reloadedDb) : JSON.stringify(this.config);
    if (this.config.tradingMode === 'LIVE' && this.userId === 'admin') {
      binanceFutures.startUserDataStream().catch(() => {});
      this.syncLiveBalance().then(() => this.broadcastStatus()).catch(() => { });
    }
    this.broadcastConfig();
    this.broadcastStatus();
    return this.config;
  }

  public getConfig(): BotConfig {
    return this.config;
  }

  private initListeners() {
    this.scanner.onSpike((alert: SpikeAlert) => {
      userLogContext.run(this.userId, () => {
        this.handleSpikeAlert(alert).catch((err: any) => {
          logger.log('ERROR', `❌ [SPIKE HANDLER ERROR] ${alert.symbol}: ${err?.message || err}`, alert.symbol);
        });
      });
    });

    this.smartMoneyScanner.onSignal((signal: SmartMoneySignal) => {
      userLogContext.run(this.userId, () => {
        this.handleSmartMoneySignal(signal);
      });
    });

    this.disposers.push(
      binanceFutures.onTickers((tickers: any[]) => {
        if (this.isDisposed) return;
        userLogContext.run(this.userId, () => {
          this.smartMoneyScanner.setPrices(tickers);
          this.onPriceTick(tickers);
        });
      }),
      binanceFutures.onRealtimePrice((symbol: string, price: number) => {
        if (this.isDisposed) return;
        if (!this.activePositions.has(symbol) && !this.pendingSignals.has(symbol)) return;
        userLogContext.run(this.userId, () => {
          this.onPriceTick([{ s: symbol, c: String(price) }]);
        });
      }),
      binanceFutures.onOrderTradeUpdate((order: any) => {
        if (this.isDisposed) return;
        userLogContext.run(this.userId, () => {
          this.handleUserOrderTradeUpdate(order).catch((err: any) => {
            logger.log('ERROR', `❌ [USER DATA STREAM HANDLER ERROR] ${err?.message || err}`);
          });
        });
      })
    );
  }

  private auditOrderEvent(symbol: string, event: string, details: Record<string, any> = {}) {
    const payload = {
      event,
      ts: Date.now(),
      ...details,
    };
    this.orderAudit.set(symbol, {
      lastEvent: event,
      lastTs: payload.ts,
      status: details.status || 'OK',
    });

    const compactSummary = Object.entries(payload)
      .filter(([key]) => key !== 'event' && key !== 'ts')
      .map(([key, value]) => {
        const rendered = typeof value === 'object' ? JSON.stringify(value) : String(value);
        return `${key}=${rendered}`;
      })
      .join(' | ');

    logger.log('INFO', `🧾 [ORDER AUDIT] ${symbol} | ${event} | ${compactSummary || 'status=OK'}`, symbol);
  }

  private syncScannerLifecycle() {
    const strat = this.config.triggerStrategy || 'SMART_MONEY';
    const isAntiM = strat === 'WICK_SNIPER_ANTI_MARTINGALE';
    this.scanner.setSuppressExhaustion(isAntiM);
    this.scanner.setIsAntiMartingale(isAntiM);
    if (!this.isRunning) {
      // Pastikan scanner tetap mati saat bot stopped meskipun updateConfig() baru dijalankan
      this.scanner.stop();
      this.smartMoneyScanner.stop();
      return;
    }
    if (strat !== 'SMART_MONEY') {
      this.scanner.start();
    } else {
      this.scanner.stop();
    }
    if (strat === 'SMART_MONEY' || strat === 'HYBRID') {
      this.smartMoneyScanner.start();
    } else {
      this.smartMoneyScanner.stop();
    }
  }

  private auditTradeLifecycle(symbol: string, phase: 'OPEN_SHORT_REQUESTED' | 'OPEN_SHORT_CONFIRMED' | 'OPEN_LONG_REQUESTED' | 'OPEN_LONG_CONFIRMED' | 'GRID_LAYER_PLACED' | 'TP_LIMIT_PLACED' | 'PARTIAL_CLOSE_REQUESTED' | 'PARTIAL_CLOSE_CONFIRMED' | 'FULL_CLOSE_REQUESTED' | 'FULL_CLOSE_CONFIRMED' | 'DB_TRADE_FINALIZED' | 'TRAILING_SL_UPDATED', details: Record<string, any> = {}) {
    this.auditOrderEvent(symbol, phase, details);
  }

  public async start() {
    if (this.isRunning) return;
    this.isRunning = true;

    return userLogContext.run(this.userId, async () => {
      await db.init();
    if (db.isConnected) {
      if (this.userId === 'admin') {
        const dbCfg = await db.loadConfig();
        if (dbCfg) {
          this.config = {
            ...this.config,
            ...dbCfg,
            exit: { ...this.config.exit, ...(dbCfg.exit || {}) },
            scanner: { ...this.config.scanner, ...(dbCfg.scanner || {}) },
            grid: { ...this.config.grid, ...(dbCfg.grid || {}) },
            telegram: { ...this.config.telegram, ...(dbCfg.telegram || {}) },
            schedule: { ...(this.config.schedule || this.getDefaultTradingScheduleConfig()), ...(dbCfg.schedule || {}) },
            security: { ...this.config.security, ...(dbCfg.security || {}) },
          };
          this.scanner.updateConfig(this.config.scanner);
          if (this.config.smartMoney) {
            this.smartMoneyScanner.updateConfig(this.config.smartMoney, this.config.scanner);
          }
          if (this.config.telegram) {
            telegram.updateConfig(this.config.telegram);
          }
          this.lastSyncedConfigJson = JSON.stringify(dbCfg);
          if (this.config.apiKey && this.config.apiSecret) {
            binanceFutures.configure(this.config.apiKey, this.config.apiSecret, this.config.isTestnet);
          }
        } else {
          await db.saveConfig(this.config);
          this.lastSyncedConfigJson = JSON.stringify(this.config);
        }
      } else {
        const userRec = await db.getUserById(this.userId);
        if (userRec && userRec.config) {
          this.config = {
            ...this.config,
            ...userRec.config,
            tradingMode: 'PAPER',
          };
          this.scanner.updateConfig(this.config.scanner);
          if (this.config.smartMoney) {
            this.smartMoneyScanner.updateConfig(this.config.smartMoney, this.config.scanner);
          }
          this.syncScannerLifecycle();
    this.updateAntiMartingaleLadderState();
          this.lastSyncedConfigJson = JSON.stringify(userRec.config);
        }
      }
      const dbState = await db.loadState(this.userId);
      if (dbState) {
        this.virtualBalance = dbState.virtualBalance;
        this.spikesDetectedToday = dbState.spikesToday || 0;
        if (dbState.activePositions && dbState.activePositions.length > 0) {
          for (const pos of dbState.activePositions) {
            this.activePositions.set(pos.symbol, pos);
          }
        }
      }
      this.syncRealtimeWatchSymbols();
      await this.syncTradesFromDb();
      const dbSpikes = await db.loadRecentSpikes(50, this.userId);
      if (dbSpikes.length > 0) {
        this.scanner.setRecentSpikes(dbSpikes);
        const now = Date.now();
        for (const s of dbSpikes) {
          if (s.status === 'SKIPPED' && s.simResult && !s.simResult.isComplete && now - s.timestamp < 35 * 60_000) {
            this.activeSimSpikes.set(s.id, s);
          }
        }
        logger.log('INFO', `📡 [DATABASE:${this.userId}] ${dbSpikes.length} riwayat spike dimuat (${this.activeSimSpikes.size} simulasi aktif dilanjutkan).`);
      }
      this.totalSpikesCount = await db.getSpikesCount(this.userId);
      await this.initDailySnapshots();
    }

    logger.log('SUCCESS', `🚀 [WICK SNIPER ENGINE AKTIF] Mode: ${this.config.tradingMode} | Leverage: ${this.config.leverage}x`);
    const isAntiMStart = this.config.triggerStrategy === 'WICK_SNIPER_ANTI_MARTINGALE';
    const effectiveSpikeStr = isAntiMStart
      ? `${this.getAntiMartingaleSpikeThreshold().threshold}% (${this.getAntiMartingaleSpikeThreshold().periodName} WIB)`
      : `${this.config.scanner.spikeMinPercent}%`;
    logger.log('INFO', `🎯 Target Spike: >= +${effectiveSpikeStr} dalam ${this.config.scanner.spikeLookbackSeconds}s | TP: ${this.config.exit.takeProfitPct}% | Hard SL: ${this.config.exit.hardStopLossPct}%`);

    await binanceFutures.syncTime();
    await binanceFutures.loadExchangeInfo();
    await binanceFutures.startTickerWebSocket(this.config.scanner.dataSource, this.config.scanner.pollingIntervalMs);
    
    if (this.config.smartMoney) {
      this.smartMoneyScanner.updateConfig(this.config.smartMoney, this.config.scanner);
    }
    this.syncScannerLifecycle();
    this.updateAntiMartingaleLadderState();

    // Pulihkan status cooldown koin dari riwayat trade terakhir di database agar tidak hilang saat restart
    try {
      const recentTrades = await db.loadRecentTrades(30, undefined, this.userId);
      const now = Date.now();
      for (const t of recentTrades) {
        if (!t.symbol || !t.timestamp) continue;
        const explicitStrat = t.strategyType || (t.paramsSnapshot as any)?.strategy;
        const isSmTrade = explicitStrat === 'SMART_MONEY' || (!explicitStrat && !!t.smartMoneyFlowStatus);
        const cooldownMins =
          t.exitReason === 'HARD_STOP_LOSS'
            ? (this.config.exit.hardStopCooldownMinutes || 60)
            : t.exitReason === 'EARLY_MOMENTUM_EXIT'
              ? (this.config.exit.earlyExitCooldownMinutes || 60)
              : (t.exitReason === 'BEP_DEFENSE' || t.exitReason === 'LADDER_BEP')
                ? (this.config.exit.bepCooldownMinutes || 15)
                : isSmTrade
                  ? (this.config.smartMoney?.cooldownMinutes || 30)
                  : t.strategyType === 'MOMENTUM_LONG'
                    ? (this.config.momentumLong?.cooldownMinutes || 15)
                    : (this.config.scanner.cooldownMinutes || 10);
        const expiry = t.timestamp + cooldownMins * 60 * 1000;
        if (expiry > now) {
          const remainingMinutes = Math.ceil((expiry - now) / 60000);
          this.scanner.setCooldown(t.symbol, remainingMinutes);
          this.smartMoneyScanner.setCooldown(t.symbol, remainingMinutes);
          logger.log(
            'INFO',
            `⏳ [COOLDOWN DIPULIHKAN] ${t.symbol} masih dalam cooldown (${remainingMinutes}m tersisa sampai ${new Date(expiry).toLocaleTimeString('id-ID')}).`,
            t.symbol
          );
        }
      }
    } catch (e: any) {
      console.warn('Gagal memulihkan cooldown trade sebelumnya:', e.message);
    }

    if (this.config.tradingMode === 'LIVE') {
      await binanceFutures.checkPositionMode();
      await binanceFutures.startUserDataStream().catch((e: any) => {
        logger.log('WARN', `⚠️ [USER STREAM START FAILED] ${e.message}`);
      });
      await this.syncLivePositions();
      await this.syncLiveBalance();
    }

    // Heartbeat ticker, time-limit check tiap 1 detik, sync live position tiap 5s, & sinkronisasi DB tiap 5 detik
    if (this.tickInterval) {
      clearInterval(this.tickInterval);
      this.tickInterval = null;
    }
    let tickCount = 0;
    this.tickInterval = setInterval(() => {
      userLogContext.run(this.userId, async () => {
        this.checkDailyReset();
        await this.checkTimeLimitsAndTrailing();
        this.broadcastStatus();
        tickCount++;
        // Update status tren BTC tiap 20 detik (selaras dengan TTL cache Binance 20s)
        if (tickCount % 20 === 0 || !this.lastBtcTrendStatus) {
          this.updateBtcTrendStatus().catch(() => {});
        }

        // Update simulasi koin yang ditolak (Shadow Trading) tiap 2 detik
        if (tickCount % 2 === 0 && this.activeSimSpikes.size > 0) {
          this.updateActiveSimSpikes();
        }

        // Evaluasi analisa pergerakan Smart Money untuk posisi floating tiap 10 detik
        if (tickCount % 10 === 0 && this.activePositions.size > 0) {
          this.updateActivePositionsSmartMoneyFlow().catch(() => {});
        }

        // Fallback Watchdog: Sinkronisasi berkala harga posisi aktif via REST untuk mencegah koin stuck
        if (tickCount % 5 === 0 && this.activePositions.size > 0) {
          this.syncActivePositionPricesViaRest().catch(() => {});
        }

        // Relaksasi interval sync posisi dan balance ke 5 detik (dari 3 detik) untuk menghemat kuota REST
        if (tickCount % 5 === 0 && this.config.tradingMode === 'LIVE') {
          await this.syncLivePositions();
          await this.syncLiveBalance();
        }
        if (tickCount % 5 === 0) {
          await this.syncConfigFromDb();
          await this.syncTradesFromDb();
        }

        if (tickCount % 15 === 0) {
          binanceFutures.measurePing().catch(() => {});
        }

        // Pemeriksaan snapshot harga 30m pasca-exit & simulasi spike tiap 30 detik
        if (tickCount % 30 === 0) {
          this.checkPendingPostExitSnapshots().catch(() => {});
          this.checkPendingSpikeSimulations().catch(() => {});
        }

        // Heartbeat Telegram Berkala (Laporan Status Rutin)
        const hbHours = this.config.telegram?.heartbeatIntervalHours ?? 6;
        if (hbHours > 0 && Date.now() - this.lastHeartbeatAt >= hbHours * 3600 * 1000) {
          this.lastHeartbeatAt = Date.now();
          this.sendHeartbeatReport().catch(() => {});
        }

        // Auto Blacklist Refresh (Setiap 1 Jam)
        if (this.config.scanner.autoBlacklist && Date.now() - this.lastAutoBlacklistRefreshAt >= 3600 * 1000) {
          this.lastAutoBlacklistRefreshAt = Date.now();
          this.scanner.refreshAutoBlacklist().catch(() => {});
        }

        // Denyut Nadi Radar Berkala (Setiap 5 Menit saat Siaga)
        const now = Date.now();
        if (now - this.lastRadarPulseAt >= 5 * 60 * 1000) {
          this.lastRadarPulseAt = now;
          const stats = this.scanner.getStats();
          const posCount = this.activePositions.size;
          const isSm = this.config.triggerStrategy === 'SMART_MONEY' || (this.config.triggerStrategy === 'HYBRID' && !!this.config.smartMoney?.enabled);
          const maxCoins = isSm
            ? Math.max(this.config.smartMoney?.maxConcurrentPositions || 0, this.config.grid?.maxConcurrentCoins || 0) || 3
            : (this.config.grid?.maxConcurrentCoins || 2);
          const availBal = this.config.tradingMode === 'LIVE' ? this.liveAvailableBalance : this.virtualBalance;
          const ticksLabel = stats.ticksPerSecond > 0 ? `${(stats.ticksPerSecond / 1000).toFixed(1)}k ticks/s` : 'aktif';
          logger.log(
            'INFO',
            `📡 [RADAR SIAGA] Memindai ${stats.trackedPairs} koin Futures (WebSocket: ${ticksLabel}) | ${posCount}/${maxCoins} posisi terbuka | Saldo: $${availBal.toFixed(2)} USDT | Status: Normal & Siaga berburu peluang...`
          );
        }

        // Peringatan Kuota API (Weight): Hanya muncul jika pemakaian kuota sudah >= 80% agar terminal tetap bersih
        const currentWeight = binanceFutures.lastUsedWeight;
        const ord10s = binanceFutures.getOrderCount10s();
        const weightPct = Math.round((currentWeight / 2400) * 100);
        const ordPct = Math.round((ord10s / 300) * 100);

        if ((weightPct >= 80 || ordPct >= 80) && (!this.lastWeightWarnAt || Date.now() - this.lastWeightWarnAt > 20000)) {
          this.lastWeightWarnAt = Date.now();
          logger.log(
            'WARN',
            `⚠️ [API WEIGHT ALERT] Pemakaian kuota API Binance tinggi: REST ${currentWeight}/2400 (${weightPct}%) | Orders 10s: ${ord10s}/300 (${ordPct}%)!`
          );
        }
        // Jika bot dihentikan dan semua posisi sudah tertutup, bersihkan interval
        if (!this.isRunning && this.activePositions.size === 0 && this.tickInterval) {
          clearInterval(this.tickInterval);
          this.tickInterval = null;
        }
      });
    }, 1000);
    });
  }

  public stop() {
    userLogContext.run(this.userId, () => {
      this.isRunning = false;
      this.scanner.stop();
      this.smartMoneyScanner.stop();
      logger.log('WARN', '🛑 Wick Sniper Engine dinonaktifkan (Tidak akan membuka trade baru).');
      if (this.activePositions.size > 0) {
        logger.log('INFO', `🛡️ Masih terdapat ${this.activePositions.size} posisi aktif. Bot tetap mengawal TP/SL hingga semua posisi selesai ditutup.`);
      } else {
        if (this.tickInterval) {
          clearInterval(this.tickInterval);
          this.tickInterval = null;
        }
      }
      this.broadcastStatus();
    });
  }

  public dispose() {
    this.isDisposed = true;
    this.isRunning = false;
    this.scanner.stop();
    this.smartMoneyScanner.stop();
    binanceFutures.updateRealtimeWatchSymbols(this.userId, []);
    if (this.tickInterval) {
      clearInterval(this.tickInterval);
      this.tickInterval = null;
    }
    for (const off of this.disposers) {
      try { off(); } catch {}
    }
    this.disposers = [];
    this.statusListeners = [];
    this.configListeners = [];
  }

  /**
   * Mencatat spike yang ditolak/dilewati filter dan menginisialisasi simulasi pelacakan pergerakan harga
   */
  private recordSkippedSpike(alert: SpikeAlert, reason: string, side: 'SHORT' | 'LONG' = 'SHORT'): void {
    alert.userId = this.userId;
    if (this.userId !== 'admin' && !alert.id.startsWith(this.userId + '_')) {
      alert.id = `${this.userId}_${alert.id}`;
    }
    alert.status = 'SKIPPED';
    alert.skipReason = reason;
    const isLong = side === 'LONG';
    const isAntiMartingale = isLong && this.config.triggerStrategy === 'WICK_SNIPER_ANTI_MARTINGALE';
    alert.paramsSnapshot = {
      ...(alert.paramsSnapshot || this.captureParamsSnapshot()),
      strategy: isAntiMartingale ? 'WICK_SNIPER_ANTI_MARTINGALE' : isLong ? 'MOMENTUM_LONG' : 'WICK_SNIPER',
    };
    const tpPct = (isLong && !isAntiMartingale)
      ? this.config.momentumLong?.takeProfitPct ?? 6
      : this.config.exit?.takeProfitPct ?? 1.6;
    const slPct = (isLong && !isAntiMartingale)
      ? this.config.momentumLong?.stopLossPct ?? 2.5
      : this.config.exit?.hardStopLossPct ?? 3.5;
    const entryPrice = alert.currentPrice || 0;

    if (entryPrice > 0) {
      let plannedLayers: PlannedSimLayer[] | undefined = undefined;
      let initialMargin = 5.0;
      const lev = this.config.leverage || 3;

      if (!isLong || isAntiMartingale) {
        const gridCfg = this.config.grid;
        const totalLayers = Math.max(1, gridCfg?.totalLayers || 7);
        const spacingPct = gridCfg?.layerSpacingPct || 1.3;
        const baseMargin = gridCfg?.marginPerLayerUsdt || 5.0;
        const isArithmetic = gridCfg?.sizingType === 'ARITHMETIC';
        const stepPct = gridCfg?.arithmeticStepPct ?? 25;
        const maxLayerCap = gridCfg?.maxMarginPerLayerCap || 55;
        const maxTotalCoin = gridCfg?.maxTotalMarginPerCoin || 55;

        plannedLayers = [];
        let accumulatedMargin = 0;

        for (let i = 0; i < totalLayers; i++) {
          let layerMargin = baseMargin;
          if (i > 0) {
            if (isArithmetic) {
              const target = baseMargin * (1 + (i * stepPct) / 100);
              layerMargin = maxLayerCap > 0 ? Math.min(maxLayerCap, target) : target;
            } else {
              const prev = plannedLayers[i - 1].marginUsdt;
              layerMargin = prev * (gridCfg?.martingaleMultiplier || 1.2);
              if (maxLayerCap > 0) layerMargin = Math.min(maxLayerCap, layerMargin);
            }
          }
          if (accumulatedMargin + layerMargin > maxTotalCoin) {
            break;
          }
          const layerPrice = parseFloat((entryPrice * (1 + (i * spacingPct) / 100)).toFixed(8));
          const layerQty = parseFloat(((layerMargin * lev) / layerPrice).toFixed(6));
          plannedLayers.push({
            layerIndex: i,
            price: layerPrice,
            marginUsdt: parseFloat(layerMargin.toFixed(2)),
            qty: layerQty,
            filled: i === 0,
          });
          accumulatedMargin += layerMargin;
        }
        initialMargin = plannedLayers.length > 0 ? plannedLayers[0].marginUsdt : baseMargin;
      }

      alert.simResult = {
        hypotheticalEntryPrice: entryPrice,
        targetTpPrice: parseFloat((entryPrice * (isLong ? 1 + tpPct / 100 : 1 - tpPct / 100)).toFixed(8)),
        hardSlPrice: parseFloat((entryPrice * (isLong ? 1 - slPct / 100 : 1 + slPct / 100)).toFixed(8)),
        side,
        highestPrice: entryPrice,
        lowestPrice: entryPrice,
        highestDiffPct: 0,
        lowestDiffPct: 0,
        outcome: 'TRACKING',
        simulatedPnlPct: 0,
        priceMovePct: 0,
        simulatedRealizedPnl: 0,
        leverage: lev,
        durationMinutes: 0,
        maxHoldMinutes: this.config.exit?.maxHoldMinutes || 45,
        isComplete: false,
        updatedAt: Date.now(),
        layersFilled: 1,
        totalLayers: plannedLayers ? plannedLayers.length : 1,
        avgEntryPrice: entryPrice,
        simulatedMarginUsed: initialMargin,
        plannedLayers,
      };
      this.activeSimSpikes.set(alert.id, alert);
    }

    db.saveSpike(alert).catch(() => { });
  }

  /**
   * Menangani Spike Lonjakan Harga yang baru saja dideteksi Scanner
   */
  private async handleSpikeAlert(alert: SpikeAlert) {
    if (!this.isRunning) return;
    alert.userId = this.userId;
    if (this.userId !== 'admin' && !alert.id.startsWith(this.userId + '_')) {
      alert.id = `${this.userId}_${alert.id}`;
    }
    if (this.config.triggerStrategy === 'SMART_MONEY') {
      this.recordSkippedSpike(alert, 'Strategi aktif Smart Money murni (abaikan spike wick)', 'SHORT');
      return;
    }
    const isAntiMartingaleLong = this.config.triggerStrategy === 'WICK_SNIPER_ANTI_MARTINGALE';
    if (isAntiMartingaleLong && alert.isExhaustion) {
      this.recordSkippedSpike(alert, 'Anti-Martingale wajib LONG (abaikan Exhaustion Reversal SHORT)', 'LONG');
      return;
    }
    const defaultSide: 'SHORT' | 'LONG' = isAntiMartingaleLong ? 'LONG' : 'SHORT';
    const symbol = alert.symbol;
    const priceChange24h = alert.priceChange24hPct ?? this.scanner.getTickerStats(symbol)?.change24hPct ?? 0;
    alert.priceChange24hPct = priceChange24h;

    this.spikesDetectedToday++;
    this.totalSpikesCount++;
    alert.paramsSnapshot = {
      ...(alert.paramsSnapshot || this.captureParamsSnapshot()),
      priceChange24hPct: priceChange24h,
    };

    // Proteksi Jadwal Operasional (Prime Time Saja)
    const scheduleCheck = this.isWithinTradingSchedule();
    if (!scheduleCheck.allowed) {
      const reason = `Di luar jadwal operasional (${scheduleCheck.reason || 'Bukan Prime Time'})`;
      logger.log(
        'INFO',
        `⏳ [JADWAL SKIP] Lonjakan pada ${symbol} diabaikan: ${scheduleCheck.currentDayWib} ${scheduleCheck.currentWibTime} di luar prime time (${scheduleCheck.reason}). Next: ${scheduleCheck.nextSessionText || '-'}.`,
        symbol
      );
      this.recordSkippedSpike(alert, reason, defaultSide);
      return;
    }

    // Proteksi lapis ganda: Cek apakah koin masih dalam masa cooldown
    if (this.scanner.isCoolingDown(symbol)) {
      const reason = `Koin ${symbol} masih dalam masa jeda cooldown antar trade`;
      logger.log('INFO', `⏳ [COOLDOWN SKIP] Lonjakan pada ${symbol} diabaikan karena masih dalam masa cooldown.`, symbol);
      this.recordSkippedSpike(alert, reason, defaultSide);
      return;
    }

    // Proteksi Circuit Breaker (Rem Kerugian Harian Maksimal)
    const maxDailyLoss = this.config.risk?.maxDailyLossUsdt ?? 0;
    if (maxDailyLoss > 0) {
      const todayStartTs = this.getStartOfDayWibTimestamp();
      const currentDailyPnl = this.cachedDbStats
        ? this.cachedDbStats.dailyPnl
        : Math.round(this.closedTrades.filter(t => t.timestamp >= todayStartTs && (this.config.tradingMode === 'PAPER' ? t.isPaper : !t.isPaper)).reduce((acc, t) => acc + t.realizedPnl, 0) * 100) / 100;

      if (currentDailyPnl <= -Math.abs(maxDailyLoss)) {
        const reason = `Circuit Breaker: Rugi harian ($${currentDailyPnl.toFixed(2)}) mencapai batas maks (-$${maxDailyLoss})`;
        logger.log(
          'WARN',
          `🛑 [CIRCUIT BREAKER] Penembakan spike ${symbol} dibatalkan! Rugi hari ini: $${currentDailyPnl.toFixed(2)} USDT <= -$${maxDailyLoss} USDT.`,
          symbol
        );
        telegram.notifyEmergencyAlert(
          'Circuit Breaker Harian Terpicu 🛑',
          `Akumulasi kerugian hari ini mencapai $${currentDailyPnl.toFixed(2)} USDT (Batas Maksimal: -$${maxDailyLoss} USDT).\n\nBot otomatis menghentikan penembakan koin baru sampai 00:00 WIB demi mengamankan sisa modal Anda.`,
          symbol
        );
        this.recordSkippedSpike(alert, reason, defaultSide);
        return;
      }
    }

    // Proteksi Batas Saldo Bebas Minimal (Min Safety Balance Floor)
    const minSafetyBalance = this.config.risk?.minSafetyBalanceUsdt ?? 0;
    const currentBalance = this.config.tradingMode === 'LIVE' ? this.liveAvailableBalance : this.virtualBalance;
    if (minSafetyBalance > 0 && currentBalance > 0 && currentBalance < minSafetyBalance) {
      const reason = `Saldo (${this.config.tradingMode === 'LIVE' ? 'bebas' : 'virtual'} $${currentBalance.toFixed(2)}) di bawah batas aman ($${minSafetyBalance})`;
      logger.log(
        'WARN',
        `🛡️ [MIN BALANCE SKIP] Saldo (${this.config.tradingMode === 'LIVE' ? 'bebas' : 'virtual'} $${currentBalance.toFixed(2)} USDT) kurang dari batas aman ($${minSafetyBalance} USDT). Lonjakan ${symbol} dilewati.`,
        symbol
      );
      telegram.notifyEmergencyAlert(
        'Saldo di Bawah Batas Aman 🛡️',
        `Saldo ${this.config.tradingMode === 'LIVE' ? 'bebas' : 'virtual'} saat ini $${currentBalance.toFixed(2)} USDT kurang dari batas aman ($${minSafetyBalance} USDT).\n\nPenembakan spike dibatalkan agar tidak membuka posisi tanpa jaring pengaman.`,
        symbol
      );
      this.recordSkippedSpike(alert, reason, defaultSide);
      return;
    }

    // Proteksi Lapis 1 (SYNCHRONOUS ATOMIC LOCK):
    // Cek kuota posisi aktif + order yang SEDANG dalam proses penembakan jaringan
    const maxCoins = this.config.grid.maxConcurrentCoins;
    const currentActiveAndDeploying = this.activePositions.size + this.deployingSymbols.size;
    if (currentActiveAndDeploying >= maxCoins) {
      const reason = `Maksimal posisi aktif (${maxCoins}) tercapai`;
      logger.log('WARN', `⚡ Spike terdeteksi pada ${symbol} (+${alert.surgePct}%), namun dilewati: Kuota koin penuh (${currentActiveAndDeploying}/${maxCoins}).`);
      this.recordSkippedSpike(alert, reason, defaultSide);
      return;
    }

    // Cek apakah koin ini sudah aktif atau sedang dalam proses penembakan
    if (this.activePositions.has(symbol) || this.deployingSymbols.has(symbol)) {
      const reason = `Sudah ada posisi aktif atau order sedang diproses pada ${symbol}`;
      this.recordSkippedSpike(alert, reason, defaultSide);
      return;
    }

    // KUNCI SLOT SEKETIKA SECARA SYNCHRONOUS SEBELUM ANY AWAIT BERJALAN!
    // Ini menghentikan koin lain yang spike di milidetik yang sama agar tidak menembus batas kuota.
    this.deployingSymbols.add(symbol);

    try {
      // Cek kuota aktual di Binance (untuk mode LIVE)
      if (this.config.tradingMode === 'LIVE') {
        try {
          const livePositions = await binanceFutures.getAllOpenPositions();
          const effectiveLiveCount = Math.max(this.activePositions.size, livePositions.length) + (this.deployingSymbols.size - 1);
          if (effectiveLiveCount >= maxCoins) {
            const reason = `Maksimal posisi aktif di Binance (${maxCoins}) tercapai`;
            logger.log('WARN', `⚡ Spike pada ${symbol} dilewati: Kuota Binance aktual penuh (${effectiveLiveCount}/${maxCoins}).`);
            this.recordSkippedSpike(alert, reason, defaultSide);
            return;
          }

          const livePos = await binanceFutures.getOpenPosition(symbol);
          if (livePos && Math.abs(livePos.positionAmt) > 0) {
            const reason = `Posisi aktif sudah ada di Binance pada ${symbol} (Qty: ${Math.abs(livePos.positionAmt)})`;
            logger.log('WARN', `⚠️ [SKIP ORDER BARU] ${symbol} sudah punya posisi aktif di Binance.`);
            this.recordSkippedSpike(alert, reason, defaultSide);
            return;
          }
        } catch (e: any) {
          logger.log('WARN', `⚠️ [CHECK LIVE POSISI] Gagal mengecek posisi aktif Binance ${symbol}: ${e.message}`);
        }
      }

      const scannerCfg = this.config.scanner;
      const defaultCooldownMins = scannerCfg?.cooldownMinutes || 10;
      const checkBottomSweep = !alert.isExhaustion && !isAntiMartingaleLong && !!scannerCfg?.skipBottomRejectionEnabled;
      const checkHybridSm = !alert.isExhaustion && this.config.triggerStrategy === 'HYBRID';
      const checkEmaPre = !alert.isExhaustion && !isAntiMartingaleLong && !!scannerCfg?.emaTrendFilterEnabled && alert.surgePct > 0;
      const checkTradeGap = scannerCfg?.tradeGapFilterEnabled !== false;
      const checkLiveSpread = this.config.tradingMode === 'LIVE' && (scannerCfg?.maxSpreadPct ?? 0) > 0;
      const shouldFetchSmartTrader = (isAntiMartingaleLong || this.config.triggerStrategy === 'WICK_SNIPER') && (scannerCfg?.smartTraderFilterEnabled !== false);
      const smartTraderMinPct = scannerCfg?.smartTraderMinLongPct ?? 55;
      const smartTraderBlockIfUnavailable = scannerCfg?.smartTraderBlockIfUnavailable !== false;
      const smartTraderCooldownMinutes = scannerCfg?.smartTraderCooldownMinutes ?? 5;
      const smPeriod = this.config.smartMoney?.period || '5m';

      // Evaluasi seluruh data indikator & filter pasar secara paralel agar cepat dan seluruh parameter teraudit lengkap (anti false-analisa)
      const [
        initialIndicators,
        bottomSweepInfo,
        hybridSmMetrics,
        emaTrendRes,
        recentTradesRes,
        spreadRes,
        fastSmRes,
      ] = await Promise.all([
        this.fetchMarketIndicators(symbol, alert.currentPrice).catch((e: any) => {
          logger.log('INFO', `[INDICATOR CHECK] Lewati cek indikator cepat ${symbol}: ${e.message}`);
          return null;
        }),
        checkBottomSweep
          ? (async () => {
              try {
                const client = await binanceFutures.getHttpClient();
                const klineRes = await client.get('/fapi/v1/klines', {
                  params: { symbol, interval: '1m', limit: 3 },
                  timeout: 900,
                });
                if (Array.isArray(klineRes.data) && klineRes.data.length >= 2) {
                  const candlesToCheck = klineRes.data.slice(-2);
                  const minRange = scannerCfg.bottomRejectionMinRangePct ?? 1.5;
                  const wickRatio = scannerCfg.bottomRejectionWickRatio ?? 2.0;
                  for (let i = 0; i < candlesToCheck.length; i++) {
                    const k = candlesToCheck[i];
                    const candle: Candle = {
                      openTime: k[0],
                      open: parseFloat(k[1]),
                      high: parseFloat(k[2]),
                      low: parseFloat(k[3]),
                      close: parseFloat(k[4]),
                      volume: parseFloat(k[5]),
                      closeTime: k[6],
                      tradesCount: k[8] ? parseInt(k[8]) : 0,
                    };
                    if (isBottomRejectionCandle(candle, minRange, wickRatio, 1.0)) {
                      const rangePct = (((candle.high - candle.low) / candle.low) * 100).toFixed(1);
                      const bouncePct = (((candle.close - candle.low) / candle.low) * 100).toFixed(1);
                      const barLabel = i === candlesToCheck.length - 1 ? '1m live' : '1m prev';
                      return {
                        swept: true,
                        actual: `V-Sweep ${barLabel} (+${bouncePct}%, range ${rangePct}%)`,
                        detail: `V-Reversal / Bottom Sweep pada ${barLabel} (Palung $${formatCryptoPrice(candle.low)} ➜ Pantul +${bouncePct}% | Rentang: ${rangePct}%)`,
                      };
                    }
                  }
                }
                return { swept: false, actual: 'Aman' };
              } catch (e: any) {
                logger.log('INFO', `[BOTTOM REJECTION FILTER] Lewati cek kline cepat ${symbol}: ${e.message}`);
                return { swept: false, actual: 'N/A (Bypass)' };
              }
            })()
          : Promise.resolve(null),
        checkHybridSm
          ? binanceFutures.getSmartMoneyMetrics(symbol, this.config.smartMoney?.period || '5m').catch(() => null)
          : Promise.resolve(null),
        checkEmaPre
          ? this.evaluateEmaTrend(symbol, alert.currentPrice).catch(() => ({ allowed: true, reason: 'Bypass error' }))
          : Promise.resolve(null),
        checkTradeGap
          ? binanceFutures.getRecentTrades(symbol, 20).catch((e: any) => {
              logger.log('INFO', `[TRADE GAP FILTER] Lewati cek trades ${symbol}: ${e.message}`);
              return null;
            })
          : Promise.resolve(null),
        checkLiveSpread
          ? binanceFutures.getOrderbookSpread(symbol).catch(() => null)
          : Promise.resolve(null),
        shouldFetchSmartTrader
          ? binanceFutures.getFastSmartTraderMetrics(symbol, smPeriod).catch(() => null)
          : Promise.resolve(null),
      ]);

      let indicators: any = initialIndicators;
      const minRsi1m = scannerCfg?.minRsi1m;
      const scannerMaxRsi1m = scannerCfg?.maxRsi1m;
      const hasMinRsi = minRsi1m !== undefined && minRsi1m > 0;
      const hasMaxRsi = scannerMaxRsi1m !== undefined && scannerMaxRsi1m > 0;
      const minVolCfg = scannerCfg?.minVolRatio ?? 0;
      const maxVolCfg = scannerCfg?.maxVolRatio ?? 0;
      const hasVolFilterCfg = minVolCfg > 0 || maxVolCfg > 0;

      // Retry cepat 1x jika RSI 1m atau Vol Ratio 1m wajib diperiksa namun belum terhitung
      if (!alert.isExhaustion && (
        ((hasMinRsi || hasMaxRsi) && (!indicators || indicators.rsi1m === undefined)) ||
        (hasVolFilterCfg && (!indicators || indicators.volRatio === undefined))
      )) {
        await new Promise((r) => setTimeout(r, 350));
        indicators = await this.fetchMarketIndicators(symbol, alert.currentPrice, true).catch(() => indicators);
      }

      const longCfg = this.config.momentumLong;
      const longMinVolRatio = longCfg?.minVolRatio ?? 4.0;
      const longMaxFunding = longCfg?.maxFundingRatePct ?? 0.05;
      const longMinSurge = longCfg?.minSurgePct ?? (scannerCfg.spikeMinPercent || 3.0);
      const btcTrend = this.getBtcTrendStatus();
      const btcAllowsLong = !btcTrend || btcTrend.canLong;
      const isMomentumLongCandidate = !alert.isExhaustion
        && !isAntiMartingaleLong
        && !!longCfg?.enabled
        && btcAllowsLong
        && alert.surgePct >= longMinSurge
        && indicators?.volRatio !== undefined
        && indicators.volRatio >= longMinVolRatio
        && (indicators.fundingRatePct === undefined || indicators.fundingRatePct <= longMaxFunding);
      const maxRsi1m = longCfg?.maxRsi1m ?? 80;
      const isRsiOverextended = isMomentumLongCandidate
        && longCfg?.maxRsiFilterEnabled === true
        && indicators?.rsi1m !== undefined
        && indicators.rsi1m > maxRsi1m;
      const simulationSide: 'SHORT' | 'LONG' = (isMomentumLongCandidate || isAntiMartingaleLong) ? 'LONG' : 'SHORT';
      const smartTraderFilterOn = !isMomentumLongCandidate && shouldFetchSmartTrader;
      const preEntrySmFlowStatus: SmartMoneyFlowStatus | null = (smartTraderFilterOn && fastSmRes)
        ? this.buildPreEntrySmartMoneyFlowStatus(fastSmRes, simulationSide, smartTraderMinPct, alert.currentPrice)
        : null;

      const qualityRes = (!alert.isExhaustion && scannerCfg?.tradeQualityScoringEnabled)
        ? await this.calculateTradeQualityScore(symbol, alert, indicators)
        : null;

      if (alert.isExhaustion) {
        logger.log(
          'INFO',
          `🎯 [EXHAUSTION SNIPER] ${symbol}: Lonjakan deviasi pucuk Top Gainer (+${alert.surgePct}%). Filter RSI 1m & Volume diabaikan sesuai desain strategi exhaustion.`,
          symbol
        );
      }

      // === SUSUN CHECKLIST AUDIT LENGKAP SELURUH FILTER ===
      const filterChecks: SpikeFilterCheck[] = [];
      const failedCooldowns: number[] = [];

      // 1. Spike Threshold (Manual vs Dynamic WIB Anti-Martingale)
      if (alert.isExhaustion) {
        filterChecks.push({
          key: 'spike',
          label: 'Spike / Exhaustion',
          enabled: true,
          passed: true,
          actual: `+${alert.surgePct.toFixed(2)}%`,
          threshold: 'Top Gainer Exhaustion',
        });
      } else if (isAntiMartingaleLong) {
        const amSpike = this.getAntiMartingaleSpikeThreshold(alert.timestamp || Date.now());
        const passSpike = alert.surgePct >= amSpike.threshold;
        filterChecks.push({
          key: 'spike',
          label: 'Dynamic Spike WIB',
          enabled: true,
          passed: passSpike,
          actual: `+${alert.surgePct.toFixed(2)}%`,
          threshold: `≥ +${amSpike.threshold}% (${amSpike.periodName} WIB)`,
        });
      } else {
        const minSpk = scannerCfg?.spikeMinPercent ?? 2.0;
        filterChecks.push({
          key: 'spike',
          label: 'Spike Trigger',
          enabled: true,
          passed: alert.surgePct >= minSpk,
          actual: `+${alert.surgePct.toFixed(2)}%`,
          threshold: `≥ +${minSpk}%`,
        });
      }

      // 2. Perubahan Harga 24 Jam (Asimetris Min & Max)
      const max24hChangePct = scannerCfg?.max24hChangePct ?? 0;
      const rawMin24hChangePct = scannerCfg?.min24hChangePct ?? 0;
      const min24hChangePct = rawMin24hChangePct > 0 ? -rawMin24hChangePct : rawMin24hChangePct;
      const has24hFilter = max24hChangePct > 0 || min24hChangePct < 0;
      const failMax24h = max24hChangePct > 0 && priceChange24h > max24hChangePct;
      const failMin24h = min24hChangePct < 0 && priceChange24h < min24hChangePct;
      const pass24h = !failMax24h && !failMin24h;
      const actual24hStr = `${priceChange24h >= 0 ? '+' : ''}${priceChange24h.toFixed(1)}%`;
      const thresh24hStr = max24hChangePct > 0 && min24hChangePct < 0
        ? `${min24hChangePct}% s/d +${max24hChangePct}%`
        : min24hChangePct < 0
          ? `≥ ${min24hChangePct}%`
          : max24hChangePct > 0
            ? `≤ +${max24hChangePct}%`
            : 'Nonaktif';
      if (!pass24h) failedCooldowns.push(defaultCooldownMins);
      filterChecks.push({
        key: 'change24h',
        label: '24h Change',
        enabled: has24hFilter,
        passed: pass24h,
        actual: actual24hStr,
        threshold: thresh24hStr,
        reason: !pass24h
          ? (failMin24h ? `Turun ${actual24hStr} < batas bawah ${min24hChangePct}%` : `Naik ${actual24hStr} > batas atas +${max24hChangePct}%`)
          : undefined,
      });

      // 3. Funding Rate (Anti-Squeeze / Crowded Positioning)
      const fr = indicators?.fundingRatePct;
      const actualFrStr = fr !== undefined ? `${fr >= 0 ? '+' : ''}${fr.toFixed(3)}%` : 'N/A';
      if (isMomentumLongCandidate) {
        const passLongFr = fr === undefined || fr <= longMaxFunding;
        filterChecks.push({
          key: 'fundingRate',
          label: 'Funding Rate',
          enabled: true,
          passed: passLongFr,
          actual: actualFrStr,
          threshold: `≤ +${longMaxFunding.toFixed(2)}%`,
        });
      } else {
        const wickFundingEnabled = scannerCfg?.fundingRateFilterEnabled !== false;
        const rawMinFr = scannerCfg?.minFundingRatePct ?? -0.10;
        const minFr = rawMinFr > 0 ? -rawMinFr : rawMinFr;
        const maxFr = scannerCfg?.maxFundingRatePct ?? 0;
        const hasFrFilter = wickFundingEnabled && (minFr < 0 || maxFr > 0);
        const failMinFr = hasFrFilter && fr !== undefined && minFr < 0 && fr < minFr;
        const failMaxFr = hasFrFilter && fr !== undefined && maxFr > 0 && fr > maxFr;
        const passFr = !failMinFr && !failMaxFr;
        const threshFrStr = !hasFrFilter
          ? 'Nonaktif'
          : (minFr < 0 && maxFr > 0
              ? `${minFr.toFixed(2)}% s/d +${maxFr.toFixed(2)}%`
              : minFr < 0
                ? `≥ ${minFr.toFixed(2)}%`
                : `≤ +${maxFr.toFixed(2)}%`);
        if (!passFr) failedCooldowns.push(defaultCooldownMins);
        filterChecks.push({
          key: 'fundingRate',
          label: 'Funding Rate',
          enabled: hasFrFilter,
          passed: passFr,
          actual: actualFrStr,
          threshold: threshFrStr,
          reason: !passFr
            ? (failMinFr ? `FR ${actualFrStr} < ${minFr.toFixed(2)}% (crowded short)` : `FR ${actualFrStr} > +${maxFr.toFixed(2)}% (crowded long)`)
            : undefined,
        });
      }

      // 4. Rasio Volume 1m (Min & Max Breakout)
      const vr = indicators?.volRatio;
      const actualVrStr = vr !== undefined ? `${vr.toFixed(1)}x` : 'N/A';
      if (alert.isExhaustion) {
        filterChecks.push({
          key: 'volRatio',
          label: 'Vol Ratio 1m',
          enabled: false,
          passed: true,
          actual: actualVrStr,
          threshold: 'Bypass (Exhaustion)',
        });
      } else if (isMomentumLongCandidate) {
        filterChecks.push({
          key: 'volRatio',
          label: 'Vol Ratio 1m',
          enabled: true,
          passed: vr !== undefined && vr >= longMinVolRatio,
          actual: actualVrStr,
          threshold: `≥ ${longMinVolRatio}x`,
        });
      } else {
        const minVol = scannerCfg?.minVolRatio ?? 0;
        const maxVol = scannerCfg?.maxVolRatio ?? 0;
        const hasVolFilter = minVol > 0 || maxVol > 0;
        const threshVolStr = !hasVolFilter
          ? 'Nonaktif'
          : (minVol > 0 && maxVol > 0 ? `${minVol}x – ${maxVol}x` : minVol > 0 ? `≥ ${minVol}x` : `≤ ${maxVol}x`);
        let passVol = true;
        let volReason: string | undefined;
        if (hasVolFilter && vr === undefined) {
          passVol = false;
          volReason = 'Vol Ratio 1m gagal dihitung (proteksi blind entry)';
          failedCooldowns.push(3);
        } else {
          const failMinVol = minVol > 0 && vr !== undefined && vr < minVol;
          const failMaxVol = maxVol > 0 && vr !== undefined && vr > maxVol;
          passVol = !failMinVol && !failMaxVol;
          if (failMinVol) {
            failedCooldowns.push(scannerCfg?.minVolRatioCooldownMinutes ?? defaultCooldownMins ?? 5);
            volReason = `Volume tipis ${actualVrStr} < ${minVol}x`;
          } else if (failMaxVol) {
            failedCooldowns.push(scannerCfg?.maxVolRatioCooldownMinutes ?? defaultCooldownMins ?? 10);
            volReason = `Breakout volume ${actualVrStr} > ${maxVol}x`;
          }
        }
        filterChecks.push({
          key: 'volRatio',
          label: 'Vol Ratio 1m',
          enabled: hasVolFilter,
          passed: passVol,
          actual: actualVrStr,
          threshold: threshVolStr,
          reason: volReason,
        });
      }

      // 5. RSI 1m (Min & Max)
      const rsiVal = indicators?.rsi1m;
      const actualRsiStr = rsiVal !== undefined ? rsiVal.toFixed(1) : 'N/A';
      if (alert.isExhaustion) {
        filterChecks.push({
          key: 'rsi1m',
          label: 'RSI 1m',
          enabled: false,
          passed: true,
          actual: actualRsiStr,
          threshold: 'Bypass (Exhaustion)',
        });
      } else if (isMomentumLongCandidate) {
        const enLongRsi = longCfg?.maxRsiFilterEnabled === true;
        const passLongRsi = !isRsiOverextended;
        if (!passLongRsi) failedCooldowns.push(longCfg?.cooldownMinutes ?? defaultCooldownMins);
        filterChecks.push({
          key: 'rsi1m',
          label: 'RSI 1m (Long)',
          enabled: enLongRsi,
          passed: passLongRsi,
          actual: actualRsiStr,
          threshold: enLongRsi ? `≤ ${maxRsi1m}` : 'Nonaktif',
          reason: !passLongRsi ? `RSI 1m ${actualRsiStr} > maks ${maxRsi1m}` : undefined,
        });
      } else {
        const enRsi = hasMinRsi || hasMaxRsi;
        const threshRsiStr = !enRsi
          ? 'Nonaktif'
          : (hasMinRsi && hasMaxRsi ? `${minRsi1m} – ${scannerMaxRsi1m}` : hasMinRsi ? `≥ ${minRsi1m}` : `≤ ${scannerMaxRsi1m}`);
        let passRsi = true;
        let rsiReason: string | undefined;
        if (enRsi && rsiVal === undefined) {
          passRsi = false;
          rsiReason = 'RSI 1m gagal dihitung (proteksi blind entry)';
          failedCooldowns.push(3);
        } else if (enRsi && hasMinRsi && rsiVal! < minRsi1m!) {
          passRsi = false;
          rsiReason = `RSI 1m ${actualRsiStr} < min ${minRsi1m}`;
          failedCooldowns.push(scannerCfg?.minRsiCooldownMinutes ?? defaultCooldownMins);
        } else if (enRsi && hasMaxRsi && rsiVal! > scannerMaxRsi1m!) {
          passRsi = false;
          rsiReason = `RSI 1m ${actualRsiStr} > maks ${scannerMaxRsi1m}`;
          failedCooldowns.push(scannerCfg?.maxRsiCooldownMinutes ?? defaultCooldownMins);
        }
        filterChecks.push({
          key: 'rsi1m',
          label: 'RSI 1m',
          enabled: enRsi,
          passed: passRsi,
          actual: actualRsiStr,
          threshold: threshRsiStr,
          reason: rsiReason,
        });
      }

      // 6. Jeda Transaksi / Tape Gap
      let calculatedTradeGapSec: number | undefined;
      if (checkTradeGap) {
        const maxAllowedGapSec = scannerCfg?.maxTradeGapSeconds ?? 10;
        let passGap = true;
        let actualGapStr = 'N/A';
        let gapReason: string | undefined;
        if (recentTradesRes && recentTradesRes.length > 0) {
          recentTradesRes.sort((a, b) => a.time - b.time);
          const nowTs = Date.now();
          const latestTrade = recentTradesRes[recentTradesRes.length - 1];
          let maxGapSec = Math.max(0, (nowTs - latestTrade.time) / 1000);
          for (let i = 1; i < recentTradesRes.length; i++) {
            const g = (recentTradesRes[i].time - recentTradesRes[i - 1].time) / 1000;
            if (g > maxGapSec) maxGapSec = g;
          }
          calculatedTradeGapSec = maxGapSec;
          if (recentTradesRes.length < 5) {
            passGap = false;
            actualGapStr = `${recentTradesRes.length} tx`;
            gapReason = `Hanya ${recentTradesRes.length} transaksi di tape`;
          } else {
            actualGapStr = `${maxGapSec.toFixed(1)}s`;
            if (maxGapSec >= maxAllowedGapSec) {
              passGap = false;
              gapReason = `Jeda transaksi ${maxGapSec.toFixed(1)}s ≥ ${maxAllowedGapSec}s`;
            }
          }
        }
        if (!passGap) {
          failedCooldowns.push(scannerCfg?.tradeGapCooldownMinutes ?? Math.min(defaultCooldownMins, 5));
        }
        filterChecks.push({
          key: 'tradeGap',
          label: 'Jeda Trade',
          enabled: true,
          passed: passGap,
          actual: actualGapStr,
          threshold: `< ${maxAllowedGapSec}s`,
          reason: gapReason,
        });
      } else {
        filterChecks.push({
          key: 'tradeGap',
          label: 'Jeda Trade',
          enabled: false,
          passed: true,
          actual: '-',
          threshold: 'Nonaktif',
        });
      }

      // 7. Bottom Sweep / V-Reversal 1m (Khusus SHORT)
      if (!isAntiMartingaleLong && !isMomentumLongCandidate) {
        const enSweep = checkBottomSweep;
        const passSweep = !enSweep || !bottomSweepInfo?.swept;
        if (!passSweep) failedCooldowns.push(defaultCooldownMins);
        filterChecks.push({
          key: 'bottomSweep',
          label: 'Bottom Sweep',
          enabled: enSweep,
          passed: passSweep,
          actual: enSweep ? (bottomSweepInfo?.actual || 'Aman') : '-',
          threshold: enSweep ? 'Tanpa V-Sweep' : (alert.isExhaustion ? 'Bypass (Exhaustion)' : 'Nonaktif'),
          reason: !passSweep ? bottomSweepInfo?.detail : undefined,
        });
      }

      // 8. Filter Makro BTC & Macro Cooldown
      const scannerBtcFilterOn = scannerCfg?.btcTrendFilterEnabled === true;
      const macroCooling = scannerBtcFilterOn && this.isMacroCutLossCoolingDown(simulationSide);
      const enBtcGuard = scannerBtcFilterOn && !alert.isExhaustion && !isMomentumLongCandidate;
      const btcBlocked = enBtcGuard && !!btcTrend && (isAntiMartingaleLong ? !btcTrend.canLong : !btcTrend.canShort);
      const passBtc = !macroCooling && !btcBlocked;
      if (btcBlocked && !macroCooling) failedCooldowns.push(defaultCooldownMins);
      filterChecks.push({
        key: 'btcMacro',
        label: 'BTC Macro',
        enabled: scannerBtcFilterOn,
        passed: passBtc,
        actual: macroCooling
          ? `Cooldown ${this.getMacroCutLossRemainingMinutes(simulationSide)}m`
          : (btcTrend ? btcTrend.trend : 'N/A'),
        threshold: scannerBtcFilterOn ? `Izinkan ${simulationSide}` : 'Nonaktif',
        reason: macroCooling
          ? `Macro Cooldown pasca Cut-Loss BTC (${simulationSide})`
          : (btcBlocked ? `BTC sedang ${btcTrend?.trend} (${simulationSide} ditahan)` : undefined),
      });

      // 9. EMA Trend Filter (Khusus SHORT)
      if (!isAntiMartingaleLong && !isMomentumLongCandidate) {
        const enEma = checkEmaPre;
        const passEma = !enEma || !!emaTrendRes?.allowed;
        if (!passEma) failedCooldowns.push(defaultCooldownMins);
        filterChecks.push({
          key: 'emaTrend',
          label: 'EMA Trend',
          enabled: enEma,
          passed: passEma,
          actual: enEma ? (passEma ? 'Aman' : (emaTrendRes?.reason || 'Bullish')) : '-',
          threshold: enEma ? `EMA ${scannerCfg.emaTrendFastPeriod ?? 9}/${scannerCfg.emaTrendSlowPeriod ?? 21}` : 'Nonaktif',
          reason: !passEma ? emaTrendRes?.reason : undefined,
        });
      }

      // 10. Trade Quality Score
      const enQuality = !alert.isExhaustion && !!scannerCfg?.tradeQualityScoringEnabled;
      const qThresh = scannerCfg?.tradeQualityThreshold ?? 60;
      const passQuality = !enQuality || !!qualityRes?.pass;
      if (!passQuality) failedCooldowns.push(defaultCooldownMins);
      filterChecks.push({
        key: 'qualityScore',
        label: 'Quality Score',
        enabled: enQuality,
        passed: passQuality,
        actual: enQuality && qualityRes ? `${qualityRes.score}/100` : '-',
        threshold: enQuality ? `≥ ${qThresh}` : 'Nonaktif',
        reason: !passQuality && qualityRes ? `Skor ${qualityRes.score}/100 < ${qThresh}` : undefined,
      });

      // 11. Hybrid Smart Money (Hanya jika mode HYBRID)
      if (this.config.triggerStrategy === 'HYBRID') {
        const smThresh = this.config.smartMoney?.thresholdShortRatio || 0.55;
        const passHybrid = !checkHybridSm || !hybridSmMetrics || hybridSmMetrics.whaleShortRatio >= smThresh;
        filterChecks.push({
          key: 'hybridSm',
          label: 'Hybrid Whale Short',
          enabled: checkHybridSm,
          passed: passHybrid,
          actual: hybridSmMetrics ? `${(hybridSmMetrics.whaleShortRatio * 100).toFixed(1)}%` : 'N/A',
          threshold: checkHybridSm ? `≥ ${(smThresh * 100).toFixed(0)}%` : 'Bypass',
          reason: !passHybrid && hybridSmMetrics ? `Whale Short ${(hybridSmMetrics.whaleShortRatio * 100).toFixed(1)}% < ${(smThresh * 100).toFixed(0)}%` : undefined,
        });
      }

      // 12. Spread Guard (Mode LIVE)
      const passSpread = !checkLiveSpread || !spreadRes || spreadRes.spreadPct <= (scannerCfg?.maxSpreadPct ?? 0);
      if (!passSpread) failedCooldowns.push(Math.min(defaultCooldownMins, 5));
      filterChecks.push({
        key: 'spread',
        label: 'Spread Bid-Ask',
        enabled: checkLiveSpread,
        passed: passSpread,
        actual: spreadRes ? `${spreadRes.spreadPct.toFixed(2)}%` : '-',
        threshold: checkLiveSpread ? `≤ ${scannerCfg?.maxSpreadPct}%` : 'Khusus LIVE',
        reason: !passSpread && spreadRes ? `Spread ${spreadRes.spreadPct.toFixed(2)}% > ${scannerCfg?.maxSpreadPct}%` : undefined,
      });

      // 13. Guard Momentum Long Mode LIVE
      if (isMomentumLongCandidate && this.config.tradingMode === 'LIVE') {
        failedCooldowns.push(longCfg?.cooldownMinutes ?? defaultCooldownMins);
        filterChecks.push({
          key: 'momentumLive',
          label: 'Mode Momentum Long',
          enabled: true,
          passed: false,
          actual: 'LIVE',
          threshold: 'Khusus PAPER',
          reason: 'Momentum Long belum mendukung eksekusi LIVE',
        });
      }

      // 13b. Smart Trader Flow Pre-Entry Gate (Wick Sniper SHORT & Anti-Martingale LONG)
      if (!isMomentumLongCandidate && (isAntiMartingaleLong || this.config.triggerStrategy === 'WICK_SNIPER')) {
        const isStFilterOn = scannerCfg?.smartTraderFilterEnabled !== false;
        const stThreshStr = isStFilterOn ? `≥ ${smartTraderMinPct}% ${simulationSide}` : 'Nonaktif';
        if (!isStFilterOn) {
          filterChecks.push({
            key: 'smartTrader',
            label: 'Smart Trader',
            enabled: false,
            passed: true,
            actual: '-',
            threshold: stThreshStr,
          });
        } else if (!preEntrySmFlowStatus) {
          const passUnavailable = !smartTraderBlockIfUnavailable;
          if (!passUnavailable) failedCooldowns.push(smartTraderCooldownMinutes);
          filterChecks.push({
            key: 'smartTrader',
            label: 'Smart Trader',
            enabled: true,
            passed: passUnavailable,
            actual: passUnavailable ? 'N/A (Bypass)' : 'N/A',
            threshold: stThreshStr,
            reason: !passUnavailable ? 'Smart Trader Flow tidak tersedia / gagal diambil (Blokir Keamanan Aktif)' : undefined,
          });
        } else {
          const stLongPct = (preEntrySmFlowStatus.smartTraderLongRatio ?? 0) * 100;
          const stShortPct = (preEntrySmFlowStatus.smartTraderShortRatio ?? 0) * 100;
          const stSamePct = simulationSide === 'LONG' ? stLongPct : stShortPct;
          const stOppPct = simulationSide === 'LONG' ? stShortPct : stLongPct;
          const oppSide = simulationSide === 'LONG' ? 'SHORT' : 'LONG';
          const isReversed = preEntrySmFlowStatus.reversalDetected === true;
          const isWeak = stSamePct < smartTraderMinPct;
          const passSt = !isReversed && !isWeak;
          if (!passSt) failedCooldowns.push(smartTraderCooldownMinutes);
          filterChecks.push({
            key: 'smartTrader',
            label: 'Smart Trader',
            enabled: true,
            passed: passSt,
            actual: `${stSamePct.toFixed(0)}% ${simulationSide[0]} / ${stOppPct.toFixed(0)}% ${oppSide[0]}`,
            threshold: stThreshStr,
            reason: isReversed
              ? `Smart Trader berbalik ${oppSide} (${stOppPct.toFixed(0)}% ${oppSide[0]} / ${stSamePct.toFixed(0)}% ${simulationSide[0]})`
              : (isWeak ? `Smart Trader ${simulationSide} ${stSamePct.toFixed(0)}% < Min ${smartTraderMinPct}%` : undefined),
          });
        }
      }

      // 14. Konfirmasi Ekor Atas / Pullback Mikro (Hanya tunggu 5-8s jika seluruh filter instan di atas sudah LOLOS!)
      let confirmedEntryPrice = alert.currentPrice;
      const checkPullback = !alert.isExhaustion && !isAntiMartingaleLong && !isMomentumLongCandidate && !!scannerCfg?.upperWickPullbackEnabled;
      const hasInstantFailure = filterChecks.some((c) => !c.passed);

      if (checkPullback) {
        const minPullbackPct = scannerCfg.upperWickPullbackMinPct ?? 0.3;
        const maxWaitSec = scannerCfg.upperWickPullbackMaxWaitSeconds ?? 5;
        if (hasInstantFailure) {
          filterChecks.push({
            key: 'pullback',
            label: 'Pullback Atas',
            enabled: true,
            passed: true,
            skippedCheck: true,
            actual: 'Tidak diuji',
            threshold: `-${minPullbackPct}% ≤${maxWaitSec}s`,
            reason: 'Dilewati karena filter instan sudah gagal',
          });
        } else {
          const waitStartTime = Date.now();
          const deadline = waitStartTime + maxWaitSec * 1000;
          let peakPrice = alert.currentPrice;
          let isConfirmed = false;
          let actualPullbackPctStr = '0.00';
          let pullbackTicks = 0;
          let lastLoggedSec = 0;

          logger.log(
            'INFO',
            `⏳ [UPPER WICK WAIT] ${symbol}: Menunggu konfirmasi ekor atas (pullback min ${minPullbackPct}% dari puncak) maks ${maxWaitSec}s...`,
            symbol
          );

          while (Date.now() < deadline) {
            const livePrice = this.scanner.getCurrentPrice(symbol);
            const currentElapsedSec = Math.min(maxWaitSec, Math.floor((Date.now() - waitStartTime) / 1000) + 1);

            if (livePrice > peakPrice) {
              peakPrice = livePrice;
              pullbackTicks = 0;
            } else if (livePrice > 0 && livePrice <= peakPrice * (1 - minPullbackPct / 100)) {
              pullbackTicks++;
              if (pullbackTicks >= 2) {
                actualPullbackPctStr = (((peakPrice - livePrice) / peakPrice) * 100).toFixed(2);
                isConfirmed = true;
                confirmedEntryPrice = livePrice;
                logger.log(
                  'SNIPER',
                  `🎯 [UPPER WICK CONFIRMED ${currentElapsedSec}/${maxWaitSec}s] ${symbol}: Pullback valid (-${actualPullbackPctStr}%) dari puncak $${formatCryptoPrice(peakPrice)} ke $${formatCryptoPrice(livePrice)}.`,
                  symbol
                );
                break;
              }
            } else {
              pullbackTicks = 0;
            }

            if (currentElapsedSec > lastLoggedSec && currentElapsedSec <= maxWaitSec && !isConfirmed) {
              lastLoggedSec = currentElapsedSec;
              const diffPct = peakPrice > 0 ? (((peakPrice - livePrice) / peakPrice) * 100) : 0;
              const pbLabel = diffPct <= 0 ? `+0.00%` : `-${diffPct.toFixed(2)}%`;
              logger.log(
                'INFO',
                `⏳ [WAIT ${currentElapsedSec}/${maxWaitSec}s] ${symbol}: Puncak $${formatCryptoPrice(peakPrice)} | Live $${formatCryptoPrice(livePrice)} (${pbLabel} / target -${minPullbackPct}%)`,
                symbol
              );
            }

            await new Promise((r) => setTimeout(r, 150));
          }

          if (!isConfirmed) {
            const runawayCooldownMins = scannerCfg.upperWickCooldownMinutes ?? defaultCooldownMins;
            failedCooldowns.push(runawayCooldownMins);
            filterChecks.push({
              key: 'pullback',
              label: 'Pullback Atas',
              enabled: true,
              passed: false,
              actual: `Runaway (0 pullback ${maxWaitSec}s)`,
              threshold: `-${minPullbackPct}% ≤${maxWaitSec}s`,
              reason: `Monster Pump / Runaway tanpa pullback -${minPullbackPct}% dlm ${maxWaitSec}s`,
            });
          } else {
            filterChecks.push({
              key: 'pullback',
              label: 'Pullback Atas',
              enabled: true,
              passed: true,
              actual: `-${actualPullbackPctStr}%`,
              threshold: `-${minPullbackPct}% ≤${maxWaitSec}s`,
            });

            // Re-validasi batas atas maxVolRatio pasca tunggu pullback (hindari gagal palsu akibat pergantian menit :00s pada minVolRatio)
            if (maxVolCfg > 0) {
              const freshInd = await this.fetchMarketIndicators(symbol, confirmedEntryPrice, true).catch(() => null);
              if (freshInd) {
                indicators = freshInd;
              }
              const freshVr = freshInd?.volRatio;
              const vrCheckItem = filterChecks.find((c) => c.key === 'volRatio');
              if (freshVr !== undefined) {
                const freshVrStr = `${freshVr.toFixed(1)}x`;
                if (vrCheckItem) vrCheckItem.actual = freshVrStr;
                if (freshVr > maxVolCfg) {
                  failedCooldowns.push(scannerCfg?.maxVolRatioCooldownMinutes ?? defaultCooldownMins ?? 10);
                  if (vrCheckItem) {
                    vrCheckItem.passed = false;
                    vrCheckItem.reason = `Breakout volume pasca-pullback ${freshVrStr} > ${maxVolCfg}x`;
                  }
                }
              }
            }
          }
        }
      }

      alert.paramsSnapshot = {
        ...(alert.paramsSnapshot || this.captureParamsSnapshot()),
        ...(preEntrySmFlowStatus ? { smartMoneyFlowStatus: preEntrySmFlowStatus } : {}),
        priceChange24hPct: priceChange24h,
        filterChecks,
        marketSnapshot: {
          priceChange24hPct: priceChange24h,
          rsi1m: indicators?.rsi1m,
          volRatio: indicators?.volRatio,
          vol1mUsdt: indicators?.vol1mUsdt,
          avgVol1mUsdt: indicators?.avgVol1mUsdt,
          fundingRatePct: indicators?.fundingRatePct,
          openInterestUsdt: indicators?.openInterestUsdt,
          spreadPct: spreadRes?.spreadPct,
          tradeGapSec: calculatedTradeGapSec,
          capturedAt: Date.now(),
        },
      };

      const failedChecks = filterChecks.filter((c) => !c.passed);
      if (failedChecks.length > 0) {
        const appliedCooldown = failedCooldowns.length > 0 ? Math.max(...failedCooldowns) : 0;
        if (appliedCooldown > 0) {
          this.scanner.setCooldown(symbol, appliedCooldown);
        }

        const alwaysShowKeys = new Set(['change24h', 'fundingRate', 'volRatio', 'rsi1m']);
        const passedSummaryChecks = filterChecks.filter(
          (c) => c.passed && !c.skippedCheck && (c.enabled || (alwaysShowKeys.has(c.key) && c.actual !== '-' && c.actual !== 'N/A'))
        );

        const failedSummary = failedChecks
          .map((c) => `${c.label}: ${c.actual} (syarat ${c.threshold})`)
          .join(' | ');
        const passedSummary = passedSummaryChecks
          .map((c) => `${c.label}: ${c.actual}${c.enabled ? '' : ' [off]'}`)
          .join(' | ');
        const skippedPullback = filterChecks.find((c) => c.skippedCheck);
        const skippedNote = skippedPullback ? ` • ⏭️ ${skippedPullback.label}: tidak diuji` : '';

        const fullReason = `❌ GAGAL (${failedChecks.length}): ${failedSummary}${passedSummary ? ` • ✅ LOLOS (${passedSummaryChecks.length}): ${passedSummary}` : ''}${skippedNote}`;

        logger.log(
          'WARN',
          `🛡️ [SPIKE SKIP] ${symbol} (${simulationSide}, +${alert.surgePct.toFixed(2)}%): ${fullReason}${appliedCooldown > 0 ? ` (cooldown ${appliedCooldown}m)` : ''}`,
          symbol
        );
        this.recordSkippedSpike(alert, fullReason, simulationSide);
        return;
      }

      if (isMomentumLongCandidate) {
        logger.log(
          'SNIPER',
          `🚀 [MOMENTUM LONG TRIGGER] ${symbol} memenuhi kriteria Super-Trend/Squeeze: Lonjakan +${alert.surgePct}%, Volume 1m ${indicators.volRatio.toFixed(1)}x rata-rata, Funding: ${indicators.fundingRatePct !== undefined ? indicators.fundingRatePct.toFixed(3) + '%' : 'N/A'}. Mengalihkan ke eksekusi LONG!`,
          symbol
        );
        const longRes = await this.deployLongPosition(symbol, confirmedEntryPrice, alert, indicators);
        if (longRes.entered) {
          alert.status = 'EXECUTING';
          alert.paramsSnapshot = {
            ...(alert.paramsSnapshot || this.captureParamsSnapshot()),
            strategy: 'MOMENTUM_LONG',
          };
          await db.saveSpike(alert).catch(() => {});
        } else {
          this.recordSkippedSpike(alert, longRes.skipReason || 'Gagal membuka posisi Momentum LONG', 'LONG');
        }
        return;
      }

      if (alert.isExhaustion) {
        alert.paramsSnapshot = {
          ...(alert.paramsSnapshot || this.captureParamsSnapshot()),
          strategy: 'EXHAUSTION_SNIPER',
          isExhaustion: true,
          exhaustionDetail: alert.exhaustionDetail,
        };
        logger.log(
          'SNIPER',
          `🎯 [EXHAUSTION TOP GAINER] ${symbol} Deviasi Pucuk (+${alert.surgePct}%, ${alert.exhaustionDetail || 'MA7 Deviasi'})! Menembakkan Jaring SHORT bertingkat (Bypass RSI)...`,
          symbol
        );
      } else if (isAntiMartingaleLong) {
        const amSpike = this.getAntiMartingaleSpikeThreshold(alert.timestamp || Date.now());
        alert.paramsSnapshot = {
          ...(alert.paramsSnapshot || this.captureParamsSnapshot()),
          strategy: 'WICK_SNIPER_ANTI_MARTINGALE',
          spikeMinPercent: amSpike.threshold,
          dynamicWeekendSpikeEnabled: amSpike.isDynamic,
          dynamicSpikePeriod: amSpike.periodName,
          dynamicSpikeDayWib: amSpike.wibDayName,
        };
        logger.log('SNIPER', `🚀 [ANTI-MARTINGALE SPIKE] ${symbol} melonjak +${alert.surgePct}% dalam ${alert.lookbackSeconds}s (Threshold: ${amSpike.threshold}% ${amSpike.periodName} WIB)! Menembakkan Jaring Pyramiding LONG ke atas...`, symbol);
      } else {
        alert.paramsSnapshot = {
          ...(alert.paramsSnapshot || this.captureParamsSnapshot()),
          strategy: 'WICK_SNIPER',
        };
        logger.log('SNIPER', `🚨 [SPONGE SPIKE DETECTED] ${symbol} melonjak +${alert.surgePct}% dalam ${alert.lookbackSeconds}s! Menembakkan Jaring SHORT bertingkat...`, symbol);
      }

      const deployRes = await this.deployGridLadder(symbol, confirmedEntryPrice, alert.surgePct, alert.lookbackSeconds, alert, indicators);
      if (deployRes.entered) {
        alert.status = 'EXECUTING';
        db.saveSpike(alert).catch(() => { });
      } else {
        this.recordSkippedSpike(alert, deployRes.skipReason || 'Order gagal dibuka ke posisi aktif', simulationSide);
      }
    } catch (err: any) {
      logger.log('ERROR', `❌ [SPIKE DEPLOY ERROR] ${symbol}: ${err?.message || err}`, symbol);
      if (!this.activePositions.has(symbol)) {
        this.recordSkippedSpike(alert, `Error eksekusi: ${err?.message || 'Internal error'}`, defaultSide);
      }
    } finally {
      // Lepaskan kunci konkurensi (slot kini sudah resmi tercatat di this.activePositions atau dibatalkan)
      this.deployingSymbols.delete(symbol);
    }
  }

  /**
   * Membuat dan mengeksekusi Posisi MOMENTUM LONG (Paper Trading / Single Layer)
   */
  private async deployLongPosition(
    symbol: string,
    currentPrice: number,
    alert: SpikeAlert,
    indicators?: any
  ): Promise<{ entered: boolean; skipReason?: string }> {
    const longCfg = this.config.momentumLong || { enabled: true };
    const leverage = longCfg.leverage || this.config.leverage || 5;
    const prec = binanceFutures.getPrecision(symbol);

    const currentTickerStats = this.scanner.getTickerStats(symbol);
    const initial24hVol = currentTickerStats?.vol24hUsdt;
    const initial24hChange = currentTickerStats?.change24hPct;

    const lowVolEnabled = this.config.exit?.lowVolumeAdaptiveEnabled ?? true;
    const lowVolThreshold = this.config.exit?.lowVolumeThresholdUsdt ?? 20_000_000;
    const lowVolMarginDivisor = Math.max(1, this.config.exit?.lowVolumeMarginDivisor ?? 2);
    const lowVolSlMult = Math.max(1, this.config.exit?.lowVolumeSlMultiplier ?? this.config.exit?.lowVolumeSlTpMultiplier ?? 2.0);
    const lowVolTpMult = Math.max(0.5, this.config.exit?.lowVolumeTpMultiplier ?? 1.0);
    const isLowVolume = lowVolEnabled && (initial24hVol || 0) > 0 && (initial24hVol || 0) < lowVolThreshold;

    const baseMargin = longCfg.marginUsdt || 3;
    const margin = isLowVolume ? (baseMargin / lowVolMarginDivisor) : baseMargin;

    let plannedQty = (margin * leverage) / currentPrice;
    if (plannedQty * currentPrice < prec.minNotional) {
      plannedQty = (prec.minNotional * 1.05) / currentPrice;
    }
    const qty = parseFloat(binanceFutures.formatQty(symbol, plannedQty));
    if (!Number.isFinite(qty) || qty <= 0) {
      const skipReason = `Kuantitas order ${symbol} tidak valid (${qty})`;
      logger.log('WARN', `⚠️ [SKIP TRADE] ${symbol}: ${skipReason}.`, symbol);
      return { entered: false, skipReason };
    }
    const actualMargin = (qty * currentPrice) / leverage;

    const slMult = isLowVolume ? lowVolSlMult : 1.0;
    const tpMult = isLowVolume ? lowVolTpMult : 1.0;
    const tpPct = (longCfg.takeProfitPct || 6.0) * tpMult;
    const slPct = (longCfg.stopLossPct || 2.5) * slMult;
    const tpPrice = parseFloat(binanceFutures.formatPrice(symbol, currentPrice * (1 + tpPct / 100)));
    const slPrice = parseFloat(binanceFutures.formatPrice(symbol, currentPrice * (1 - slPct / 100)));

    const layer0: GridLayer = {
      layerIndex: 0,
      price: currentPrice,
      qty,
      marginUsdt: actualMargin,
      volumeUsdt: parseFloat((qty * currentPrice).toFixed(2)),
      vol24hUsdt: initial24hVol,
      marketVolume1mUsdt: indicators?.vol1mUsdt,
      rsi: indicators?.rsi1m,
      status: 'FILLED',
      filledAt: Date.now(),
    };

    if (!this.getBtcTrendStatus()) {
      await this.updateBtcTrendStatus().catch(() => null);
    }
    const entryBtcSnap = this.snapshotBtcTrend();

    const initialPos: ActivePosition = {
      id: `${symbol}_LONG_${Date.now()}`,
      symbol,
      side: 'LONG',
      strategyType: 'MOMENTUM_LONG',
      leverage,
      totalQty: qty,
      avgEntryPrice: currentPrice,
      currentPrice,
      unrealizedPnl: 0,
      pnlPct: 0,
      peakPnlPct: 0,
      totalMarginUsed: actualMargin,
      layers: [layer0],
      openedAt: Date.now(),
      targetTpPrice: tpPrice,
      hardSlPrice: slPrice,
      status: 'SNIPING',
      trailingTpActive: false,
      highestPrice: currentPrice,
      lowestPrice: currentPrice,
      entryTrend: entryBtcSnap?.trend || 'SIDEWAYS',
      entryBtcPrice: entryBtcSnap?.btcPrice,
      btcTrendStatus: entryBtcSnap,
      priceChange24hPct: initial24hChange,
      paramsSnapshot: {
        strategy: 'MOMENTUM_LONG',
        priceChange24hPct: initial24hChange,
        surgePct: alert.surgePct,
        volRatio: indicators?.volRatio,
        fundingRatePct: indicators?.fundingRatePct,
        takeProfitPct: tpPct,
        stopLossPct: slPct,
        maxRsiFilterEnabled: longCfg.maxRsiFilterEnabled ?? false,
        maxRsi1m: longCfg.maxRsi1m ?? 80,
        trailingTpEnabled: longCfg.trailingTpEnabled ?? true,
        trailingActivationPct: longCfg.trailingActivationPct ?? 1.5,
        trailingCallbackPct: longCfg.trailingCallbackPct ?? 0.8,
        tradingMode: this.config.tradingMode,
        marginUsdt: actualMargin,
        leverage,
        btcTrendStatus: entryBtcSnap,
        btcCondition: this.formatBtcCondition(entryBtcSnap),
      },
      marketSnapshot: {
        volRatio: indicators?.volRatio,
        fundingRatePct: indicators?.fundingRatePct,
        rsi1m: indicators?.rsi1m,
        vol1mUsdt: indicators?.vol1mUsdt,
        avgVol1mUsdt: indicators?.avgVol1mUsdt,
        openInterestUsdt: indicators?.openInterestUsdt,
        surgePct: alert.surgePct,
        lookbackSeconds: alert.lookbackSeconds,
        vol24hUsdt: initial24hVol,
        priceChange24hPct: initial24hChange,
        high24h: currentTickerStats?.high24h,
        low24h: currentTickerStats?.low24h,
        capturedAt: Date.now(),
      },
    };

    this.activePositions.set(symbol, initialPos);
    await this.persistState();

    logger.log(
      'SUCCESS',
      `🚀 [MOMENTUM LONG PAPER ENTRY] ${symbol}: Terisi instan @ $${formatCryptoPrice(currentPrice)} (Margin: $${actualMargin.toFixed(2)}, Qty: ${qty}) | TP: $${formatCryptoPrice(tpPrice)} (+${tpPct}%) | Hard SL: $${formatCryptoPrice(slPrice)} (-${slPct}%) | Trailing: ${longCfg.trailingTpEnabled !== false ? 'Aktif' : 'Nonaktif'}`,
      symbol
    );

    telegram.notifyNewOrder(
      initialPos,
      this.config.tradingMode,
      alert.surgePct,
      alert.lookbackSeconds,
      0,
      tpPct,
      slPct
    );

    this.broadcastStatus();
    return { entered: true };
  }

  /**
   * Membuat dan menembakkan Jaring Order SHORT bertingkat
   */
  private async deployGridLadder(
    symbol: string,
    currentPrice: number,
    surgePct: number = 0,
    lookbackSeconds: number = 20,
    alert?: SpikeAlert,
    indicators?: any
  ): Promise<{ entered: boolean; skipReason?: string }> {
    const gridCfg = this.config.grid;
    const exitCfg = this.config.exit;
    let leverage = this.config.leverage || 5;
    const prec = binanceFutures.getPrecision(symbol);

    const currentTickerStats = this.scanner.getTickerStats(symbol);
    const initial24hVol = currentTickerStats?.vol24hUsdt;
    const initial24hChange = currentTickerStats?.change24hPct;

    const lowVolEnabled = exitCfg.lowVolumeAdaptiveEnabled ?? true;
    const lowVolThreshold = exitCfg.lowVolumeThresholdUsdt ?? 20_000_000;
    const lowVolMarginDivisor = Math.max(1, exitCfg.lowVolumeMarginDivisor ?? 2);
    const lowVolSlMult = Math.max(1, exitCfg.lowVolumeSlMultiplier ?? exitCfg.lowVolumeSlTpMultiplier ?? 2.0);
    const lowVolTpMult = Math.max(0.5, exitCfg.lowVolumeTpMultiplier ?? 1.0);
    const isLowVolume = lowVolEnabled && (initial24hVol || 0) > 0 && (initial24hVol || 0) < lowVolThreshold;

    const layers: GridLayer[] = [];
    const baseMargin = gridCfg.marginPerLayerUsdt;
    const effectiveBaseMargin = isLowVolume ? (baseMargin / lowVolMarginDivisor) : baseMargin;
    let currentMargin = effectiveBaseMargin;
    let totalPlannedMargin = 0;

    // Layer 0: Langsung terisi di harga pasar saat spike (Market / Immediate entry)
    let layer0Planned = (currentMargin * leverage) / currentPrice;
    if (layer0Planned * currentPrice < prec.minNotional) {
      layer0Planned = (prec.minNotional * 1.05) / currentPrice;
    }
    const layer0Qty = parseFloat(binanceFutures.formatQty(symbol, layer0Planned));
    const layer0ActualMargin = (layer0Qty * currentPrice) / leverage;

    if (!Number.isFinite(layer0Qty) || layer0Qty <= 0 || !Number.isFinite(layer0ActualMargin)) {
      const skipReason = `Kuantitas Layer 0 ${symbol} tidak valid (${layer0Qty})`;
      logger.log('WARN', `⚠️ [SKIP TRADE] ${symbol}: ${skipReason}.`, symbol);
      return { entered: false, skipReason };
    }

    if (layer0ActualMargin > gridCfg.maxTotalMarginPerCoin) {
      const skipReason = `Margin min Layer 0 ($${layer0ActualMargin.toFixed(2)}) > batas maxTotalMarginPerCoin ($${gridCfg.maxTotalMarginPerCoin})`;
      logger.log(
        'WARN',
        `⚠️ [SKIP TRADE] ${symbol}: Margin minimum Layer 0 ($${layer0ActualMargin.toFixed(2)}) melebihi batas maxTotalMarginPerCoin ($${gridCfg.maxTotalMarginPerCoin}). Koin dibatalkan untuk melindungi modal.`,
        symbol
      );
      return { entered: false, skipReason };
    }

    const layer0VolumeUsdt = parseFloat((layer0Qty * currentPrice).toFixed(2));
    layers.push({
      layerIndex: 0,
      price: currentPrice,
      qty: layer0Qty,
      marginUsdt: layer0ActualMargin,
      volumeUsdt: layer0VolumeUsdt,
      vol24hUsdt: initial24hVol,
      status: 'FILLED',
      filledAt: Date.now(),
    });
    totalPlannedMargin += layer0ActualMargin;

    // Layer 1 hingga N: Diletakkan berjarak layerSpacingPct di atas harga pasar
    for (let i = 1; i < gridCfg.totalLayers; i++) {
      if (gridCfg.sizingType === 'ARITHMETIC') {
        const stepPct = gridCfg.arithmeticStepPct ?? 25;
        const targetMargin = effectiveBaseMargin * (1 + (i * stepPct) / 100);
        currentMargin = gridCfg.maxMarginPerLayerCap && gridCfg.maxMarginPerLayerCap > 0
          ? Math.min(gridCfg.maxMarginPerLayerCap, targetMargin)
          : targetMargin;
      } else {
        currentMargin *= gridCfg.martingaleMultiplier;
        if (gridCfg.maxMarginPerLayerCap && gridCfg.maxMarginPerLayerCap > 0) {
          currentMargin = Math.min(gridCfg.maxMarginPerLayerCap, currentMargin);
        }
      }

      const layerPrice = currentPrice * (1 + (i * gridCfg.layerSpacingPct) / 100);
      let layerPlanned = (currentMargin * leverage) / layerPrice;
      if (layerPlanned * layerPrice < prec.minNotional) {
        layerPlanned = (prec.minNotional * 1.05) / layerPrice;
      }
      const layerQty = parseFloat(binanceFutures.formatQty(symbol, layerPlanned));
      const layerActualMargin = (layerQty * layerPrice) / leverage;

      // Proteksi ketat: Pastikan akumulasi margin nyata TIDAK MELEBIHI batas maxTotalMarginPerCoin!
      if (totalPlannedMargin + layerActualMargin > gridCfg.maxTotalMarginPerCoin) {
        break;
      }

      const layerVolumeUsdt = parseFloat((layerQty * layerPrice).toFixed(2));
      layers.push({
        layerIndex: i,
        price: parseFloat(binanceFutures.formatPrice(symbol, layerPrice)),
        qty: layerQty,
        marginUsdt: layerActualMargin,
        volumeUsdt: layerVolumeUsdt,
        vol24hUsdt: initial24hVol,
        status: 'PENDING',
      });
      totalPlannedMargin += layerActualMargin;
    }

    const isExhaustion = alert?.isExhaustion || false;
    const isAntiMartingaleLong = !isExhaustion && this.config.triggerStrategy === 'WICK_SNIPER_ANTI_MARTINGALE';
    const posSide: 'LONG' | 'SHORT' = isAntiMartingaleLong ? 'LONG' : 'SHORT';
    const entryOrderSide: 'BUY' | 'SELL' = isAntiMartingaleLong ? 'BUY' : 'SELL';
    const strategyType: ActivePosition['strategyType'] = isExhaustion
      ? 'EXHAUSTION_SNIPER'
      : isAntiMartingaleLong
        ? 'WICK_SNIPER_ANTI_MARTINGALE'
        : 'WICK_SNIPER';
    const exhaustionDetail = alert?.exhaustionDetail;
    const amSpike = this.getAntiMartingaleSpikeThreshold();
    const entryReason = isExhaustion
      ? `🎯 Top Gainer Exhaustion Reversal (${exhaustionDetail || 'MA7 Deviasi Pucuk'}) [Abaikan RSI 1m]`
      : isAntiMartingaleLong
        ? `🚀 Anti-Martingale Pyramiding LONG (+${surgePct}% dlm ${lookbackSeconds}s | Min ${amSpike.threshold}% ${amSpike.periodName} WIB)`
        : `🚨 Wick Spike Lonjakan +${surgePct}% (${lookbackSeconds}s)`;

    const totalPlannedLayers = layers.length;
    const isMultiLayerGrid = totalPlannedLayers > 1;
    const lastPlannedLayer = layers[totalPlannedLayers - 1];
    const emergencyBuffer = exitCfg.gridEmergencySlBufferPct ?? 2.5;

    let initialHardSl: number;
    let initialSlDesc: string | undefined;

    if (isAntiMartingaleLong) {
      const effSlPct = exitCfg.hardStopLossPct * (isLowVolume ? lowVolSlMult : 1.0);
      initialHardSl = parseFloat(binanceFutures.formatPrice(symbol, currentPrice * (1 - effSlPct / 100)));
      initialSlDesc = `Anti-Martingale Hard SL (-${effSlPct.toFixed(2)}%)`;
    } else if (isMultiLayerGrid && exitCfg.atrDeferHardStopBeforeLastLayer !== false) {
      initialHardSl = parseFloat(binanceFutures.formatPrice(
        symbol,
        lastPlannedLayer.price * (1 + emergencyBuffer / 100)
      ));
      initialSlDesc = `Grid Emergency SL (+${emergencyBuffer}% di luar Layer Terakhir #${totalPlannedLayers - 1} @ $${lastPlannedLayer.price})`;
    } else {
      initialHardSl = currentPrice * (1 + (exitCfg.hardStopLossPct * (isLowVolume ? lowVolSlMult : 1.0)) / 100);
      initialSlDesc = `Hard SL (${exitCfg.hardStopLossPct}%)`;
    }

    const effTpPct = exitCfg.takeProfitPct * (isLowVolume ? lowVolTpMult : 1.0);
    const isAntiMartingaleLadder = isAntiMartingaleLong && !!exitCfg.antiMartingaleAutoLadderEnabled && this.isAntiMartingaleLadderActive();
    const isLadderActiveInit = isAntiMartingaleLong
      ? isAntiMartingaleLadder
      : (!isExhaustion && !!exitCfg.ladderExitEnabled);
    const totalLadderStepsInit = isAntiMartingaleLong
      ? Math.max(2, Math.min(6, exitCfg.antiMartingaleLadderSteps || 2))
      : Math.max(2, Math.min(6, exitCfg.ladderSteps || 3));

    let initialTargetTp: number;
    let initialTargetTp2: number;

    if (isAntiMartingaleLong) {
      if (isAntiMartingaleLadder) {
        const { tp1Pct, tp2Pct } = this.getAntiMartingaleLadderTargets(totalLadderStepsInit, isLowVolume ? lowVolTpMult : 1.0);
        initialTargetTp = parseFloat(binanceFutures.formatPrice(symbol, currentPrice * (1 + tp1Pct / 100)));
        initialTargetTp2 = parseFloat(binanceFutures.formatPrice(symbol, currentPrice * (1 + tp2Pct / 100)));
      } else {
        initialTargetTp = currentPrice * (1 + effTpPct / 100);
        initialTargetTp2 = initialTargetTp;
      }
    } else {
      initialTargetTp = currentPrice * (1 - (exitCfg.takeProfitPct * (exitCfg.ladderExitEnabled ? 0.5 : 1.0) * (isLowVolume ? lowVolTpMult : 1.0)) / 100);
      initialTargetTp2 = currentPrice * (1 - ((exitCfg.takeProfit2Pct && exitCfg.takeProfit2Pct > 0 ? exitCfg.takeProfit2Pct : exitCfg.takeProfitPct * 2) * (isLowVolume ? lowVolTpMult : 1.0)) / 100);
    }

    if (!this.getBtcTrendStatus()) {
      await this.updateBtcTrendStatus().catch(() => null);
    }
    const gridBtcSnap = this.snapshotBtcTrend();

    const initialPos: ActivePosition = {
      id: `${symbol}_${Date.now()}`,
      symbol,
      side: posSide,
      strategyType,
      isExhaustion,
      exhaustionDetail,
      entryReason,
      leverage,
      totalQty: layer0Qty,
      avgEntryPrice: currentPrice,
      currentPrice,
      highestPrice: currentPrice,
      lowestPrice: currentPrice,
      unrealizedPnl: 0,
      pnlPct: 0,
      peakPnlPct: 0,
      totalMarginUsed: layers[0].marginUsdt,
      layers,
      openedAt: Date.now(),
      targetTpPrice: initialTargetTp,
      targetTp2Price: initialTargetTp2,
      isLadderActive: isLadderActiveInit,
      totalLadderSteps: isLadderActiveInit ? totalLadderStepsInit : undefined,
      hardSlPrice: initialHardSl,
      slDescription: initialSlDesc,
      status: 'SNIPING',
      entryTrend: gridBtcSnap?.trend || 'SIDEWAYS',
      entryBtcPrice: gridBtcSnap?.btcPrice,
      btcTrendStatus: gridBtcSnap,
      smartMoneyFlowStatus: alert?.paramsSnapshot?.smartMoneyFlowStatus,
      priceChange24hPct: initial24hChange,
      paramsSnapshot: {
        ...this.captureParamsSnapshot(),
        ...(alert?.paramsSnapshot?.smartMoneyFlowStatus ? { smartMoneyFlowStatus: alert.paramsSnapshot.smartMoneyFlowStatus } : {}),
        strategy: strategyType,
        isExhaustion,
        exhaustionDetail,
        spikeMinPercent: isAntiMartingaleLong ? amSpike.threshold : this.config.scanner?.spikeMinPercent,
        dynamicWeekendSpikeEnabled: isAntiMartingaleLong ? (this.config.scanner?.dynamicWeekendSpikeEnabled !== false) : undefined,
        dynamicSpikePeriod: isAntiMartingaleLong ? amSpike.periodName : undefined,
        dynamicSpikeDayWib: isAntiMartingaleLong ? amSpike.wibDayName : undefined,
        entryReason,
        signalReason: entryReason,
        hardSlPrice: initialHardSl,
        slDescription: initialSlDesc,
        priceChange24hPct: initial24hChange,
        isLowVolumeAdjusted: isLowVolume,
        vol24hUsdt: initial24hVol,
        lowVolumeThresholdUsdt: lowVolThreshold,
        lowVolumeMarginDivisor: lowVolMarginDivisor,
        lowVolumeSlMultiplier: lowVolSlMult,
        lowVolumeTpMultiplier: lowVolTpMult,
        lowVolumeSlTpMultiplier: lowVolSlMult,
      },
      marketSnapshot: {
        vol24hUsdt: initial24hVol,
        priceChange24hPct: initial24hChange,
        high24h: currentTickerStats?.high24h,
        low24h: currentTickerStats?.low24h,
        surgePct,
        lookbackSeconds,
        capturedAt: Date.now(),
        rsi1m: indicators?.rsi1m,
        volRatio: indicators?.volRatio,
        fundingRatePct: indicators?.fundingRatePct,
      },
    };

    if (this.config.exit.atrDynamicSlTpEnabled) {
      await this.applyAtrTargetsToPosition(initialPos, currentPrice);
    }

    if (this.config.tradingMode === 'LIVE') {
      // Defensive double-check: jangan pernah menaruh order baru jika Binance sudah aktif di symbol yang sama
      try {
        const existingLivePos = await binanceFutures.getOpenPosition(symbol);
        if (existingLivePos && Math.abs(existingLivePos.positionAmt) > 0) {
          const skipReason = `Posisi aktif sudah ada di Binance pada ${symbol} (${Math.abs(existingLivePos.positionAmt)})`;
          logger.log('WARN', `⚠️ [BLOCK DUPLICATE ENTRY] ${symbol} sudah punya posisi aktif di Binance (${Math.abs(existingLivePos.positionAmt)}). Membatalkan order tambahan agar tidak avg down.`);
          return { entered: false, skipReason };
        }
      } catch (e: any) {
        logger.log('WARN', `⚠️ [BLOCK DUPLICATE ENTRY] Gagal cek posisi live ${symbol}: ${e.message}`);
      }

      // Live Trading: Jalankan setLeverage & setMarginType
      try {
        const [actualLev] = await Promise.all([
          binanceFutures.setLeverage(symbol, leverage),
          binanceFutures.setMarginType(symbol, this.config.marginType || 'CROSSED'),
        ]);
        if (actualLev && actualLev > 0 && actualLev !== leverage) {
          logger.log('INFO', `ℹ️ [LEVERAGE DISESUAIKAN] ${symbol}: Binance membatasi leverage koin ini ke ${actualLev}x (Config: ${leverage}x).`, symbol);
          leverage = actualLev;
          initialPos.leverage = actualLev;
        }
      } catch { }

      // 1. Eksekusi market order untuk layer 0 (Mendukung One-Way & Hedge Mode)
      this.auditTradeLifecycle(symbol, `OPEN_${posSide}_REQUESTED`, {
        side: entryOrderSide,
        qty: layer0Qty,
        price: currentPrice,
        status: 'SENT',
      });

      const orderStartTime = Date.now();
      const res0 = await binanceFutures.openMarketOrder(symbol, entryOrderSide, layer0Qty);
      const orderLatencyMs = Date.now() - orderStartTime;
      if (!res0?.orderId) {
        const errMsg = binanceFutures.lastOrderError || 'Cek saldo USDT atau izin Futures API Key.';
        logger.log(
          'ERROR',
          `❌ [ORDER GAGAL] Gagal membuka Layer 0 ${posSide} untuk ${symbol} di Binance (${orderLatencyMs}ms)! Membatalkan penempatan jaring. Alasan: ${errMsg}`,
          symbol
        );
        telegram.notifyMarginInsufficient(symbol, 'Membuka Posisi Awal (Layer #0)', {
          reason: errMsg,
          availableBalance: this.liveAvailableBalance > 0 ? this.liveAvailableBalance : undefined,
          requiredAmount: (currentPrice * layer0Qty) / leverage,
        });

        // Auto-Cooldown: Jika order ditolak Binance (misal koin Pre-Market / not whitelisted / margin),
        // pasang cooldown agar scanner tidak berulang kali menembak koin yang sama & membuang kuota API.
        const isNotWhitelisted = errMsg.toLowerCase().includes('white list') || errMsg.toLowerCase().includes('whitelist');
        const cooldownMins = isNotWhitelisted ? 120 : (this.config.scanner.cooldownMinutes || 20);
        this.scanner.setCooldown(symbol, cooldownMins);
        logger.log('INFO', `⏳ [AUTO-COOLDOWN] ${symbol} diberi cooldown ${cooldownMins} menit untuk mencegah spam order gagal.`, symbol);
        return { entered: false, skipReason: `Order Binance Layer 0 gagal: ${errMsg}` };
      }
      layers[0].orderId = String(res0.orderId);

      // Sinkronisasi HARGA & KUANTITAS EKSEKUSI RIIL dari Binance matching engine
      let executedQty = parseFloat(res0.executedQty || '0');
      let cumQuote = parseFloat(res0.cumQuote || '0');
      let realEntryPrice = parseFloat(res0.avgPrice || '0');
      if ((!realEntryPrice || realEntryPrice <= 0) && executedQty > 0 && cumQuote > 0) {
        realEntryPrice = cumQuote / executedQty;
      }

      // Jika avgPrice masih 0 (karena Binance Futures API merespon status NEW seketika sebelum pembukuan fill selesai),
      // gunakan getOrder() dan query posisi riil untuk memastikan harga modal bot 100% SAMA PERSIS dengan Binance
      if (!realEntryPrice || realEntryPrice <= 0) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        try {
          if (res0.orderId) {
            const filledOrder = await binanceFutures.getOrder(symbol, res0.orderId);
            if (filledOrder && parseFloat(filledOrder.avgPrice || '0') > 0) {
              realEntryPrice = parseFloat(filledOrder.avgPrice);
              executedQty = parseFloat(filledOrder.executedQty || '0');
            }
          }
          if (!realEntryPrice || realEntryPrice <= 0) {
            const realPos = await binanceFutures.getOpenPosition(symbol, posSide);
            if (realPos && Math.abs(realPos.positionAmt) > 0 && realPos.entryPrice > 0) {
              realEntryPrice = realPos.entryPrice;
              executedQty = Math.abs(realPos.positionAmt);
            }
          }
          if (!realEntryPrice || realEntryPrice <= 0) {
            const recentTrades = await binanceFutures.getUserTrades(symbol, 5);
            const entryTrade = recentTrades.find(
              (t: any) => t.side === entryOrderSide && (!res0.orderId || String(t.orderId) === String(res0.orderId))
            ) || recentTrades.find((t: any) => t.side === entryOrderSide);
            if (entryTrade && parseFloat(entryTrade.price) > 0) {
              realEntryPrice = parseFloat(entryTrade.price);
              executedQty = parseFloat(entryTrade.qty || '0');
            }
          }
        } catch (e: any) {
          console.warn(`[Sync Entry] Gagal mengambil posisi riil Binance: ${e.message}`);
        }
      }

      if (realEntryPrice > 0) {
        layers[0].price = realEntryPrice;
        initialPos.avgEntryPrice = realEntryPrice;
        initialPos.currentPrice = realEntryPrice;
        this.auditTradeLifecycle(symbol, `OPEN_${posSide}_CONFIRMED`, {
          side: entryOrderSide,
          qty: executedQty || layer0Qty,
          entryPrice: realEntryPrice,
          status: 'CONFIRMED',
        });
        if (executedQty > 0) {
          layers[0].qty = executedQty;
          initialPos.totalQty = executedQty;
          layers[0].marginUsdt = (executedQty * realEntryPrice) / leverage;
          layers[0].volumeUsdt = parseFloat((executedQty * realEntryPrice).toFixed(2));
          initialPos.totalMarginUsed = layers[0].marginUsdt;
        }

        // Sinkronkan ulang harga Limit Order layer 1 ke atas dengan jangkar harga eksekusi riil (realEntryPrice)
        let runningMargin = effectiveBaseMargin;
        let runningTotalMargin = layers[0].marginUsdt;
        const validLayers = [layers[0]];

        for (let i = 1; i < layers.length; i++) {
          if (gridCfg.sizingType === 'ARITHMETIC') {
            const stepPct = gridCfg.arithmeticStepPct ?? 25;
            const targetMargin = effectiveBaseMargin * (1 + (i * stepPct) / 100);
            runningMargin = gridCfg.maxMarginPerLayerCap && gridCfg.maxMarginPerLayerCap > 0
              ? Math.min(gridCfg.maxMarginPerLayerCap, targetMargin)
              : targetMargin;
          } else {
            runningMargin *= gridCfg.martingaleMultiplier;
            if (gridCfg.maxMarginPerLayerCap && gridCfg.maxMarginPerLayerCap > 0) {
              runningMargin = Math.min(gridCfg.maxMarginPerLayerCap, runningMargin);
            }
          }
          const layerPrice = realEntryPrice * (1 + (i * gridCfg.layerSpacingPct) / 100);
          let layerPlanned = (runningMargin * leverage) / layerPrice;
          if (layerPlanned * layerPrice < prec.minNotional) {
            layerPlanned = (prec.minNotional * 1.05) / layerPrice;
          }
          const formattedPrice = parseFloat(binanceFutures.formatPrice(symbol, layerPrice));
          const formattedQty = parseFloat(binanceFutures.formatQty(symbol, layerPlanned));
          const actualMargin = (formattedQty * formattedPrice) / leverage;

          if (runningTotalMargin + actualMargin > gridCfg.maxTotalMarginPerCoin) {
            break;
          }

          layers[i].price = formattedPrice;
          layers[i].qty = formattedQty;
          layers[i].marginUsdt = actualMargin;
          layers[i].volumeUsdt = parseFloat((formattedQty * formattedPrice).toFixed(2));
          validLayers.push(layers[i]);
          runningTotalMargin += actualMargin;
        }
        layers.length = 0;
        layers.push(...validLayers);
        initialPos.layers = layers;

        // Hitung ulang target TP dan SL berdasarkan harga eksekusi riil Binance
        if (isAntiMartingaleLong) {
          const effSlPct = exitCfg.hardStopLossPct * (isLowVolume ? lowVolSlMult : 1.0);
          initialPos.targetTpPrice = realEntryPrice * (1 + effTpPct / 100);
          initialPos.targetTp2Price = initialPos.targetTpPrice;
          initialPos.hardSlPrice = parseFloat(binanceFutures.formatPrice(symbol, realEntryPrice * (1 - effSlPct / 100)));
          initialPos.slDescription = `Anti-Martingale Hard SL (-${effSlPct.toFixed(2)}% dari Avg Entry $${formatCryptoPrice(realEntryPrice)})`;
        } else {
          initialPos.targetTpPrice = realEntryPrice * (1 - exitCfg.takeProfitPct / 100);
          const tp2Pct = exitCfg.takeProfit2Pct && exitCfg.takeProfit2Pct > 0 ? exitCfg.takeProfit2Pct : exitCfg.takeProfitPct * 2;
          initialPos.targetTp2Price = realEntryPrice * (1 - tp2Pct / 100);

          if (isMultiLayerGrid && exitCfg.atrDeferHardStopBeforeLastLayer !== false) {
            const lastValidLayer = layers[layers.length - 1];
            initialPos.hardSlPrice = parseFloat(binanceFutures.formatPrice(
              symbol,
              lastValidLayer.price * (1 + emergencyBuffer / 100)
            ));
            initialPos.slDescription = `Grid Emergency SL (+${emergencyBuffer}% di luar Layer Terakhir #${layers.length - 1} @ $${lastValidLayer.price})`;
          } else {
            initialPos.hardSlPrice = realEntryPrice * (1 + exitCfg.hardStopLossPct / 100);
            initialPos.slDescription = `Hard SL (${exitCfg.hardStopLossPct}%)`;
          }
        }
        if (this.config.exit.atrDynamicSlTpEnabled) {
          await this.applyAtrTargetsToPosition(initialPos, realEntryPrice);
        }
        const ratio = exitCfg.partialTpRatio || 0.7;
        const tpLogInfo = !isAntiMartingaleLong && exitCfg.partialTpEnabled
          ? `Dual TP: TP1 (${Math.round(ratio * 100)}% @ $${initialPos.targetTpPrice.toFixed(6)}) | TP2 (${100 - Math.round(ratio * 100)}% @ $${initialPos.targetTp2Price.toFixed(6)})`
          : `Target TP: $${initialPos.targetTpPrice.toFixed(6)} (${isAntiMartingaleLong ? '+' : '-'}${effTpPct.toFixed(2)}%)`;
        logger.log(
          'SUCCESS',
          `⚡ [EXEC SPEED] ${symbol} Layer #0 (${posSide}) terisi riil di Binance dalam ${orderLatencyMs}ms @ $${realEntryPrice.toFixed(6)} (Qty: ${executedQty || layer0Qty}) | ${tpLogInfo}`,
          symbol
        );
      }

      // SMART GRID QUEUE: Untuk SHORT, pasang Limit Order jaring atas ke Binance.
      // Untuk Anti-Martingale LONG, beli tambahan berada DI ATAS harga pasar (tidak bisa Limit Buy biasa karena langsung match);
      // jaring atas dipantau real-time oleh monitorPositions untuk memicu Market Buy seketika saat harga tembus naik!
      // Jika minLayerFillDelaySeconds > 0, tunda pemasangan Layer #1+ selama X detik pertama (deployAllLayersAtOnce dinonaktifkan).
      const layerDelaySec = Math.max(0, gridCfg.minLayerFillDelaySeconds ?? 0);
      const effectiveDeployAll = layerDelaySec > 0 ? false : !!gridCfg.deployAllLayersAtOnce;
      const QUEUE_DEPTH = effectiveDeployAll ? layers.length : 2;
      const initialActiveLayers = (isAntiMartingaleLong || layerDelaySec > 0) ? [] : layers.slice(1, 1 + QUEUE_DEPTH);
      const queuedLayers = (isAntiMartingaleLong || layerDelaySec > 0) ? layers.slice(1) : layers.slice(1 + QUEUE_DEPTH);

      const batchPayload = initialActiveLayers.map((l) => ({
        symbol,
        side: 'SELL',
        type: 'LIMIT',
        quantity: binanceFutures.formatQty(symbol, l.qty),
        price: binanceFutures.formatPrice(symbol, l.price),
        timeInForce: 'GTC',
      }));

      this.activePositions.set(symbol, initialPos);

      // PRIORITAS UTAMA: Pasang Limit Take Profit SEKETIKA secara paralel (tanpa menunggu batch order selesai)
      // Ini memangkas 200-300ms delay agar order Limit TP langsung siap menangkap pullback wick
      const tpPromise = this.syncLiveTakeProfitOrder(initialPos).catch(() => { });

      if (isAntiMartingaleLong && layers.length > 1) {
        logger.log(
          'INFO',
          `🪜 [ANTI-MARTINGALE PYRAMID SIAGA] ${symbol} LONG: ${layers.length - 1} jaring beli atas (${layers.slice(1).map((l) => `#${l.layerIndex} @ $${formatCryptoPrice(l.price)}`).join(', ')}) siap ditembak Market Buy saat harga naik${layerDelaySec > 0 ? ` (jeda awal ${layerDelaySec}s)` : ''}.`,
          symbol
        );
      } else if (!isAntiMartingaleLong && layerDelaySec > 0 && layers.length > 1) {
        logger.log(
          'INFO',
          `⏱️ [LAYER DELAY AKTIF] ${symbol}: Pemasangan Layer #1+ (${layers.length - 1} jaring) ditunda selama ${layerDelaySec} detik pertama sejak entry (biarkan L0 uji SL jika langsung bablas).`,
          symbol
        );
      }

      if (batchPayload.length > 0) {
        for (const layer of initialActiveLayers) {
          this.auditTradeLifecycle(symbol, 'GRID_LAYER_PLACED', {
            layerIndex: layer.layerIndex,
            side: 'SELL',
            price: layer.price,
            qty: layer.qty,
            status: 'SENT',
          });
        }

        binanceFutures.sendBatchOrders(batchPayload).then((batchRes) => {
          let placedCount = 0;
          let failedCount = 0;
          let failureReason = '';

          for (let i = 0; i < batchRes.length && i < initialActiveLayers.length; i++) {
            const item = batchRes[i];
            const targetLayer = initialActiveLayers[i];
            if (item?.orderId) {
              targetLayer.orderId = String(item.orderId);
              placedCount++;
            } else {
              failedCount++;
              targetLayer.status = 'CANCELLED';
              const code = item?.code || item?.error?.code;
              const msg = item?.msg || item?.error?.msg || (typeof item === 'string' ? item : '');
              if (!failureReason && (code || msg)) {
                failureReason = code ? `[${code}] ${msg}` : msg;
              }
            }
          }

          if (queuedLayers.length > 0) {
            logger.log(
              'INFO',
              `⏳ [SMART GRID QUEUE] ${symbol}: ${placedCount} order limit terpasang di Binance (Layer #1..#${initialActiveLayers.length}). ${queuedLayers.length} layer berikutnya (Layer #${initialActiveLayers.length + 1}..#${layers.length - 1}) disimpan dalam antrean bot.`,
              symbol
            );
          }

          const totalRequested = initialActiveLayers.length;
          if (failedCount > 0 || placedCount < totalRequested) {
            const isMarginError = failureReason.toLowerCase().includes('margin') || failureReason.includes('-2019');
            const reasonText = isMarginError
              ? `Margin Insufficient (Saldo USDT tidak cukup)`
              : (failureReason || 'Order ditolak Binance');

            logger.log(
              'WARN',
              `⚠️ [GRID KURANG SALDO / DITOLAK] ${symbol}: Hanya ${placedCount}/${totalRequested} jaring terpasang. Alasan: ${reasonText}`,
              symbol
            );

            telegram.notifyMarginInsufficient(symbol, 'Penempatan Jaring Averaging (Layer 1+)', {
              placedLayers: placedCount,
              totalLayers: totalRequested,
              reason: reasonText,
              availableBalance: this.liveAvailableBalance > 0 ? this.liveAvailableBalance : undefined,
            });
          }
        }).catch((err: any) => {
          logger.log('ERROR', `❌ [BATCH GRID ERROR] ${symbol}: ${err.message}`, symbol);
          telegram.notifyMarginInsufficient(symbol, 'Penempatan Jaring Averaging (Layer 1+)', {
            placedLayers: 0,
            totalLayers: initialActiveLayers.length,
            reason: err.message,
            availableBalance: this.liveAvailableBalance > 0 ? this.liveAvailableBalance : undefined,
          });
        });
      }

      await tpPromise;
    } else {
      this.activePositions.set(symbol, initialPos);
    }
    this.persistState();
    this.broadcastStatus();

    telegram.notifyNewOrder(
      initialPos,
      this.config.tradingMode,
      surgePct,
      lookbackSeconds,
      gridCfg.layerSpacingPct,
      parseFloat(Math.abs(((initialPos.targetTpPrice - initialPos.avgEntryPrice) / initialPos.avgEntryPrice) * 100).toFixed(2)),
      parseFloat(Math.abs(((initialPos.hardSlPrice - initialPos.avgEntryPrice) / initialPos.avgEntryPrice) * 100).toFixed(2))
    );

    if (this.config.tradingMode !== 'LIVE') {
      const paperRatio = exitCfg.partialTpRatio || 0.7;
      const paperTpLog = !isAntiMartingaleLong && exitCfg.partialTpEnabled
        ? `Dual TP: TP1 (${Math.round(paperRatio * 100)}% @ $${initialPos.targetTpPrice.toFixed(6)}) | TP2 (${100 - Math.round(paperRatio * 100)}% @ $${(initialPos.targetTp2Price || initialPos.avgEntryPrice * (1 - (exitCfg.takeProfit2Pct || exitCfg.takeProfitPct * 2) / 100)).toFixed(6)})`
        : `Target TP: $${initialPos.targetTpPrice.toFixed(6)} (${isAntiMartingaleLong ? '+' : '-'}${effTpPct.toFixed(2)}%)`;

      logger.log(
        'SUCCESS',
        `⚡ [EXEC SPEED] ${symbol} Layer #0 (${posSide}) Paper Order terisi instan (12ms) @ $${initialPos.avgEntryPrice.toFixed(6)} | ${paperTpLog}`,
        symbol
      );
    }

    // Asinkron perkaya snapshot indikator pasar saat Entry (0ms delay pada eksekusi order)
    this.enrichMarketSnapshot(initialPos, surgePct, lookbackSeconds).catch(() => {});
    return { entered: true };
  }

  /**
   * Evaluasi Antrean Sinyal Pending (The Golden Triad: Whale Anchor + Trailing Rebound + TTL/Invalidation)
   */
  private async evaluatePendingSignals(tickers: any[]) {
    if (this.pendingSignals.size === 0) return;
    const now = Date.now();
    const smCfg = this.config.smartMoney || this.getDefaultSmartMoneyConfig();

    const tickerPriceMap = new Map<string, number>();
    for (const t of tickers) {
      const p = parseFloat(t.c || t.p || '0');
      if (p > 0) tickerPriceMap.set(t.s, p);
    }

    if (smCfg.executionMode === 'DIRECT_MARKET' || smCfg.pullbackConfirmationEnabled === false) {
      this.pendingSignals.clear();
      this.broadcastStatus();
      return;
    }

    const items = Array.from(this.pendingSignals.values());
    for (const item of items) {
      const symbol = item.symbol;
      const livePrice = tickerPriceMap.get(symbol) || this.scanner.getCurrentPrice(symbol);
      if (livePrice <= 0) continue;

      item.currentPrice = livePrice;
      const isLong = item.side === 'LONG';

      // 0. Cek Cooldown Pasca Macro Cut-Loss
      if (this.isMacroCutLossCoolingDown(item.side)) {
        this.pendingSignals.delete(symbol);
        logger.log(
          'INFO',
          `🛑 [WATCHLIST MACRO CANCEL] ${symbol} (${item.side}): Dibatalkan karena terjadi Macro Cut-Loss BTC pada arah ${item.side}.`,
          symbol
        );
        this.broadcastStatus();
        continue;
      }

      // 1. Cek Kedaluwarsa (Signal TTL)
      if (now >= item.expiresAt) {
        this.pendingSignals.delete(symbol);
        logger.log(
          'INFO',
          `⏳ [WATCHLIST EXPIRED] ${symbol} (${item.side}): Batas waktu tunggu diskon ${Math.round((item.expiresAt - item.createdAt) / 60000)}m habis (Live: $${formatCryptoPrice(livePrice)}, Target: $${formatCryptoPrice(item.targetEntryPrice)}). Sinyal dibatalkan.`,
          symbol
        );
        this.broadcastStatus();
        continue;
      }

      // 2. Cek Batas Invalidasi (Struktur Pasar Rusak / Dumping Terlalu Dalam)
      const isInvalidated = isLong ? (livePrice <= item.invalidationPrice) : (livePrice >= item.invalidationPrice);
      if (isInvalidated) {
        this.pendingSignals.delete(symbol);
        const reason = isLong
          ? `Harga anjlok tembus $${formatCryptoPrice(item.invalidationPrice)} di bawah batas aman modal Paus`
          : `Harga meroket tembus $${formatCryptoPrice(item.invalidationPrice)} di atas batas aman modal Paus`;
        logger.log(
          'WARN',
          `🛑 [WATCHLIST INVALIDATED] ${symbol} (${item.side}): Dibatalkan karena ${reason}. Struktur tren rusak.`,
          symbol
        );
        this.broadcastStatus();
        continue;
      }

      // 3. Status WAITING_DISCOUNT: Tunggu harga menyentuh zona diskon
      if (item.status === 'WAITING_DISCOUNT') {
        const inDiscountZone = isLong ? (livePrice <= item.targetEntryPrice) : (livePrice >= item.targetEntryPrice);
        if (inDiscountZone) {
          item.status = 'ARMED';
          item.armedAt = now;
          if (isLong) {
            item.lowestPrice = livePrice;
          } else {
            item.highestPrice = livePrice;
          }
          item.currentReboundPct = 0;
          logger.log(
            'SNIPER',
            `🎯 [PULLBACK ARMED] ${symbol} (${item.side}): Harga menyentuh area diskon target $${formatCryptoPrice(item.targetEntryPrice)} (Harga saat ini: $${formatCryptoPrice(livePrice)}). Mengaktifkan Trailing Rebound (+${item.targetReboundPct}%)...`,
            symbol
          );
          this.broadcastStatus();
        }
        continue;
      }

      // 4. Status ARMED: Trailing Rebound Confirmation (Anti Pisau Jatuh)
      if (item.status === 'ARMED') {
        if (isLong) {
          if (!item.lowestPrice || livePrice < item.lowestPrice) {
            item.lowestPrice = livePrice;
          }
          const reboundPct = ((livePrice - item.lowestPrice) / item.lowestPrice) * 100;
          item.currentReboundPct = parseFloat(reboundPct.toFixed(2));

          if (reboundPct >= item.targetReboundPct) {
            const maxConcurrent = Math.max(
              smCfg.maxConcurrentPositions || 0,
              this.config.grid?.maxConcurrentCoins || 0
            ) || 3;
            if (this.activePositions.size + this.deployingSymbols.size >= maxConcurrent) {
              return; // Kuota penuh, biarkan tetap ARMED menunggu posisi lain close
            }

            this.pendingSignals.delete(symbol);
            this.deployingSymbols.add(symbol);
            logger.log(
              'SUCCESS',
              `🚀 [TRAILING REBOUND TRIGGER] ${symbol} LONG: Terkonfirmasi pantulan +${reboundPct.toFixed(2)}% dari dasar $${formatCryptoPrice(item.lowestPrice)} ke $${formatCryptoPrice(livePrice)}! Mengeksekusi order...`,
              symbol
            );

            try {
              item.signal.currentPrice = livePrice;
              item.signal.triggerPrice = livePrice;
              await this.deploySmartMoneyPosition(item.signal);
            } catch (err: any) {
              logger.log('ERROR', `❌ [SMART MONEY TRIGGER ERROR] ${symbol}: ${err?.message || err}`, symbol);
            } finally {
              this.deployingSymbols.delete(symbol);
            }
            this.broadcastStatus();
            continue;
          }
        } else {
          // SHORT
          if (!item.highestPrice || livePrice > item.highestPrice) {
            item.highestPrice = livePrice;
          }
          const reboundPct = ((item.highestPrice - livePrice) / item.highestPrice) * 100;
          item.currentReboundPct = parseFloat(reboundPct.toFixed(2));

          if (reboundPct >= item.targetReboundPct) {
            const maxConcurrent = Math.max(
              smCfg.maxConcurrentPositions || 0,
              this.config.grid?.maxConcurrentCoins || 0
            ) || 3;
            if (this.activePositions.size + this.deployingSymbols.size >= maxConcurrent) {
              return; // Kuota penuh, biarkan tetap ARMED
            }

            this.pendingSignals.delete(symbol);
            this.deployingSymbols.add(symbol);
            logger.log(
              'SUCCESS',
              `🚀 [TRAILING REBOUND TRIGGER] ${symbol} SHORT: Terkonfirmasi pantulan -${reboundPct.toFixed(2)}% dari puncak $${formatCryptoPrice(item.highestPrice)} ke $${formatCryptoPrice(livePrice)}! Mengeksekusi order...`,
              symbol
            );

            try {
              item.signal.currentPrice = livePrice;
              item.signal.triggerPrice = livePrice;
              await this.deploySmartMoneyPosition(item.signal);
            } catch (err: any) {
              logger.log('ERROR', `❌ [SMART MONEY TRIGGER ERROR] ${symbol}: ${err?.message || err}`, symbol);
            } finally {
              this.deployingSymbols.delete(symbol);
            }
            this.broadcastStatus();
            continue;
          }
        }
      }
    }
  }

  public cancelPendingSignal(symbol: string): boolean {
    const sym = symbol.toUpperCase();
    if (this.pendingSignals.has(sym)) {
      this.pendingSignals.delete(sym);
      logger.log('INFO', `🗑️ [WATCHLIST BATAL] Sinyal ${sym} dibatalkan dari antrean jemputan oleh pengguna.`, sym);
      this.broadcastStatus();
      return true;
    }
    return false;
  }

  public async forceTriggerPendingSignal(symbol: string): Promise<boolean> {
    const sym = symbol.toUpperCase();
    const item = this.pendingSignals.get(sym);
    if (!item) return false;
    this.pendingSignals.delete(sym);
    this.deployingSymbols.add(sym);
    logger.log('INFO', `⚡ [WATCHLIST FORCE TRIGGER] Mengeksekusi manual ${sym} (${item.side}) dari antrean jemputan...`, sym);
    try {
      const livePrice = this.scanner.getCurrentPrice(sym);
      if (livePrice > 0) item.signal.currentPrice = livePrice;
      await this.deploySmartMoneyPosition(item.signal);
    } catch (err: any) {
      logger.log('ERROR', `❌ [FORCE TRIGGER ERROR] ${sym}: ${err?.message || err}`, sym);
    } finally {
      this.deployingSymbols.delete(sym);
    }
    this.broadcastStatus();
    return true;
  }

  /**
   * Fallback Watchdog: Sinkronisasi harga posisi aktif via REST jika stream WebSocket drop/stuck
   */
  private async syncActivePositionPricesViaRest(): Promise<void> {
    if (this.activePositions.size === 0) return;
    try {
      const symbols = Array.from(this.activePositions.keys());
      const tickers = await binanceFutures.fetchAllTickerPrices();
      if (tickers && tickers.length > 0) {
        const activeTickers = tickers.filter((t: any) => symbols.includes(t.s || t.symbol));
        if (activeTickers.length > 0) {
          await this.onPriceTick(activeTickers);
        }
      }
    } catch {}
  }

  /**
   * Pembaruan live harga dari WebSocket untuk mengecek trigger jaring dan TP/SL
   */
  private async onPriceTick(tickers: any[]) {
    // 1. Evaluasi Antrean Sinyal Pending (2-Stage Execution: Watchlist -> Armed -> Rebound Trigger)
    if (this.pendingSignals.size > 0) {
      await this.evaluatePendingSignals(tickers);
    }

    if (this.activePositions.size === 0) return;

    for (const t of tickers) {
      const symbol = t.s || t.symbol;
      const pos = this.activePositions.get(symbol);
      if (!pos) continue;
      if (pos.status === 'CLOSING' || pos.status === 'CLOSED' || this.closingSymbols.has(symbol)) continue;

      const currentPrice = parseFloat(t.c || t.p || t.price || '0');
      if (currentPrice <= 0) continue;

      pos.currentPrice = currentPrice;
      pos.highestPrice = Math.max(pos.highestPrice || currentPrice, currentPrice);
      pos.lowestPrice = Math.min(pos.lowestPrice || currentPrice, currentPrice);
      const samples = this.priceMomentum.get(symbol) || [];
      // Subsample: max 1 sample per 15s agar "bullish candle" = tren 15 detik, bukan tick noise
      const lastSample = samples.length > 0 ? samples[samples.length - 1] : null;
      if (!lastSample || Date.now() - lastSample.time >= 15_000) {
        samples.push({ price: currentPrice, time: Date.now() });
      }
      const recentSamples = samples.filter((sample) => Date.now() - sample.time <= 90_000).slice(-8);
      this.priceMomentum.set(symbol, recentSamples);

      // 1. Cek layer fill:
      // - Mode PAPER: simulasi pengisian jaring pada tick pasar
      // - Mode LIVE: SHORT memakai Limit Order di Binance (syncLivePositions), sedangkan Anti-Martingale LONG
      //   dipicu Market Buy seketika oleh bot saat harga menembus jaring atas (pyramiding breakout)
      const isAntiMartingale = pos.strategyType === 'WICK_SNIPER_ANTI_MARTINGALE';
      const layerDelayMs = pos.strategyType !== 'SMART_MONEY'
        ? Math.max(0, (this.config.grid?.minLayerFillDelaySeconds ?? 0) * 1000)
        : 0;
      const isLayerDelayBlocking = layerDelayMs > 0 && (Date.now() - pos.openedAt) < layerDelayMs;
      if (this.config.tradingMode === 'PAPER') {
        let layersChanged = false;
        for (const layer of pos.layers) {
          if (layer.layerIndex > 0 && isLayerDelayBlocking) continue;
          const isHit = isAntiMartingale
            ? (currentPrice >= layer.price && (!!this.config.exit.trailingTpEnabled || layer.price < pos.targetTpPrice))
            : (pos.side === 'LONG' ? (currentPrice <= layer.price) : (currentPrice >= layer.price));
          if (layer.status === 'PENDING' && isHit) {
            layer.status = 'FILLED';
            layer.filledAt = Date.now();
            layer.volumeUsdt = layer.volumeUsdt || parseFloat((layer.qty * layer.price).toFixed(2));
            await this.enrichLayerMarketData(pos.symbol, layer).catch(() => {});
            layersChanged = true;
            const emaTag = layer.emaDesc ? ` • ${layer.emaDesc}` : '';
            logger.log(
              'SNIPER',
              isAntiMartingale
                ? `🪜 [ANTI-MARTINGALE PAPER] ${symbol} Layer #${layer.layerIndex} terbeli naik @ ${layer.price} (Qty: ${layer.qty}, Margin: $${layer.marginUsdt.toFixed(2)})${emaTag}`
                : `🕸️ [LAYER TERISI PAPER] ${symbol} Layer #${layer.layerIndex} terisi @ ${layer.price} (Qty: ${layer.qty}, Margin: ${layer.marginUsdt.toFixed(2)})${emaTag}`,
              symbol
            );
            telegram.notifyLayerFill(
              pos,
              layer,
              pos.layers.filter((l) => l.status === 'FILLED').length,
              pos.layers.length
            );
            // Layer terisi
          }
        }

        // 2. Jika ada layer baru yang terisi, hitung ulang Average Entry Price & Target TP
        if (layersChanged) {
          await this.recalculatePositionAverage(pos);
          this.updateTrailingSL(pos);
          pos.trailingTpActive = false;
          pos.trailingRunnerPrice = undefined;
          pos.peakPnlPct = 0;
          // Reset acuan puncak ATH/ATL agar tidak mewarisi harga ekstrem sebelum averaging
          pos.highestPrice = currentPrice;
          pos.lowestPrice = currentPrice;
          this.persistState();
        }
      } else if (
        isAntiMartingale &&
        pos.status === 'SNIPING' &&
        !isLayerDelayBlocking &&
        !pos.trailingTpActive &&
        !this.pyramidingSymbols.has(symbol) &&
        !this.closingSymbols.has(symbol) &&
        (this.config.exit.trailingTpEnabled || currentPrice < pos.targetTpPrice)
      ) {
        const nextUpperLayer = pos.layers.find(
          (l) =>
            l.status === 'PENDING' &&
            l.layerIndex > 0 &&
            currentPrice >= l.price &&
            (this.config.exit.trailingTpEnabled || l.price < pos.targetTpPrice)
        );
        if (nextUpperLayer) {
          void this.executeAntiMartingaleLayerLive(pos, nextUpperLayer);
        }
      }

      // 3. Hitung Floating PnL
      const isLong = pos.side === 'LONG';
      const pnl = isLong ? (currentPrice - pos.avgEntryPrice) * pos.totalQty : (pos.avgEntryPrice - currentPrice) * pos.totalQty;
      pos.unrealizedPnl = Math.round(pnl * 100) / 100;
      pos.pnlPct = Math.round(((isLong ? (currentPrice - pos.avgEntryPrice) : (pos.avgEntryPrice - currentPrice)) / pos.avgEntryPrice) * pos.leverage * 1000) / 10;

      if (pos.pnlPct > pos.peakPnlPct) {
        pos.peakPnlPct = pos.pnlPct;
      }
      if (pos.maxAdversePnlPct === undefined || pos.pnlPct < pos.maxAdversePnlPct) {
        pos.maxAdversePnlPct = pos.pnlPct;
      }

      // Evaluasi Tutup Segera saat Trend Bergeser (Regime Shift Exit):
      // Jika posisi dibuka saat market Sideways lalu bergeser ke Bearish, atau Bullish ke Sideways/Bearish (LONG),
      // atau sebaliknya (SHORT):
      // 1. Profit Locking: Jika posisi sudah profit minimal trendShiftMinProfitPct (default: 0.5%), langsung ditutup segera.
      // 2. Cut Loss Darurat (Macro Invalidation): Jika trend berbalik berlawanan (Bullish/Sideways ➜ Bearish untuk LONG,
      //    atau Bearish/Sideways ➜ Bullish untuk SHORT) dan BTC bergerak melawan posisi >= trendShiftBtcDeltaPct (default: 0.5%),
      //    seluruh posisi aktif segera ditutup bahkan jika sedang floating loss demi menyelamatkan sisa modal.
      if (this.config.exit.trendShiftExitEnabled !== false) {
        const isSmartMoneyPos = pos.strategyType === 'SMART_MONEY' || (!pos.strategyType && !!pos.smartMoneyFlowStatus);
        const applyToWickSniper = this.config.exit.trendShiftWickSniperEnabled === true;
        if (isSmartMoneyPos || applyToWickSniper) {
          const entryTrend = pos.entryTrend || pos.btcTrendStatus?.trend || 'SIDEWAYS';
          const currentBtcStatus = this.lastBtcTrendStatus || binanceFutures.getLastBtcTrendStatus();
          const currentTrend = currentBtcStatus?.trend;
          if (currentTrend && currentTrend !== entryTrend) {
            const isLongShiftProfit = (entryTrend === 'SIDEWAYS' && currentTrend === 'BEARISH') ||
                                      (entryTrend === 'BULLISH' && (currentTrend === 'SIDEWAYS' || currentTrend === 'BEARISH'));
            const isShortShiftProfit = (entryTrend === 'SIDEWAYS' && currentTrend === 'BULLISH') ||
                                       (entryTrend === 'BEARISH' && (currentTrend === 'SIDEWAYS' || currentTrend === 'BULLISH'));

            const isLongAdverseShift = (entryTrend === 'BULLISH' || entryTrend === 'SIDEWAYS') && currentTrend === 'BEARISH';
            const isShortAdverseShift = (entryTrend === 'BEARISH' || entryTrend === 'SIDEWAYS') && currentTrend === 'BULLISH';

            if ((isLong && (isLongShiftProfit || isLongAdverseShift)) || (!isLong && (isShortShiftProfit || isShortAdverseShift))) {
              const minProfit = this.config.exit.trendShiftMinProfitPct ?? 0.5;
              const priceProfitPct = isLong
                ? ((currentPrice - pos.avgEntryPrice) / pos.avgEntryPrice) * 100
                : ((pos.avgEntryPrice - currentPrice) / pos.avgEntryPrice) * 100;

              // 1. Amankan Profit jika posisi sudah untung >= minProfit%
              if (((isLong && isLongShiftProfit) || (!isLong && isShortShiftProfit)) && priceProfitPct >= minProfit) {
                logger.log(
                  'SUCCESS',
                  `🔄 [TREND SHIFT EXIT] ${pos.symbol} (${pos.side}): Trend Macro BTC bergeser ${entryTrend} ➜ ${currentTrend}! Menutup posisi segera karena sudah profit pergerakan harga +${priceProfitPct.toFixed(2)}% (>= min ${minProfit}%) @ $${formatCryptoPrice(currentPrice)}.`,
                  pos.symbol
                );
                this.closePosition(pos, 'TREND_SHIFT_EXIT', currentPrice);
                continue;
              }

              // 2. Cut Loss Darurat (Tutup posisi rugi/floating loss saat BTC berbalik dan menembus jarak >= btcDeltaThreshold% dari EMA 50)
              if (this.config.exit.trendShiftCloseOnLoss !== false) {
                const btcDeltaThreshold = this.config.exit.trendShiftBtcDeltaPct ?? 0.5;
                const currentBtcPrice = currentBtcStatus?.btcPrice;
                const btcEma = currentBtcStatus?.ema;

                let isBtcDeltaTriggered = false;
                let btcDeltaDetail = '';

                if (isLong && isLongAdverseShift) {
                  // Long ditutup darurat jika BTC berbalik ke BEARISH dan breakdown >= btcDeltaThreshold% di bawah EMA 50
                  const btcBelowEma = (currentBtcStatus?.diffPct !== undefined && currentBtcStatus.diffPct < 0)
                    ? Math.abs(currentBtcStatus.diffPct)
                    : 0;

                  if (btcBelowEma >= btcDeltaThreshold) {
                    isBtcDeltaTriggered = true;
                    btcDeltaDetail = `BTC breakdown -${btcBelowEma.toFixed(2)}% di bawah EMA50 ($${currentBtcPrice?.toFixed(0)} vs EMA $${btcEma?.toFixed(0)})`;
                  }
                } else if (!isLong && isShortAdverseShift) {
                  // Short ditutup darurat jika BTC berbalik ke BULLISH dan breakout >= btcDeltaThreshold% di atas EMA 50
                  const btcAboveEma = (currentBtcStatus?.diffPct !== undefined && currentBtcStatus.diffPct > 0)
                    ? currentBtcStatus.diffPct
                    : 0;

                  if (btcAboveEma >= btcDeltaThreshold) {
                    isBtcDeltaTriggered = true;
                    btcDeltaDetail = `BTC breakout +${btcAboveEma.toFixed(2)}% di atas EMA50 ($${currentBtcPrice?.toFixed(0)} vs EMA $${btcEma?.toFixed(0)})`;
                  }
                }

                if (isBtcDeltaTriggered) {
                  logger.log(
                    'WARN',
                    `🚨 [REGIME SHIFT CUT-LOSS] ${pos.symbol} (${pos.side}): Trend Macro BTC berbalik ${entryTrend} ➜ ${currentTrend} & ${btcDeltaDetail} (jarak EMA >= ${btcDeltaThreshold}%)! Menutup posisi darurat @ $${formatCryptoPrice(currentPrice)} (PnL: ${priceProfitPct >= 0 ? '+' : ''}${priceProfitPct.toFixed(2)}%) demi memotong risiko kerugian lebih dalam.`,
                    pos.symbol
                  );

                  // Aktifkan Jeda / Cooldown Pasca Macro Cut-Loss untuk arah posisi ini
                  const cooldownMins = this.config.exit?.trendShiftCooldownMinutes ?? 45;
                  if (cooldownMins > 0) {
                    this.macroCutLossCooldownUntil[pos.side] = Date.now() + cooldownMins * 60 * 1000;
                    for (const [sym, pendingItem] of this.pendingSignals.entries()) {
                      if (pendingItem.side === pos.side) {
                        this.pendingSignals.delete(sym);
                        logger.log('INFO', `🛑 [WATCHLIST MACRO PURGE] ${sym} (${pos.side}) dihapus dari watchlist antrean sinyal pasca Macro Cut-Loss BTC.`, sym);
                      }
                    }
                  }

                  this.closePosition(pos, 'TREND_SHIFT_EXIT', currentPrice);
                  continue;
                }
              }
            }
          }
        }
      }

      // Auto Break-Even (BEP) untuk SMART_MONEY saat profit mencapai bepTriggerPrice
      if (
        pos.strategyType === 'SMART_MONEY' &&
        !pos.isAutoBepDone &&
        pos.bepTriggerPrice &&
        this.config.smartMoney?.autoBepEnabled !== false
      ) {
        const bepHit = isLong
          ? currentPrice >= pos.bepTriggerPrice
          : currentPrice <= pos.bepTriggerPrice;
        if (bepHit) {
          pos.isAutoBepDone = true;
          const bepBufferPct = this.config.smartMoney?.autoBepBufferPct ?? 0.3;
          pos.hardSlPrice = parseFloat(
            binanceFutures.formatPrice(
              pos.symbol,
              isLong
                ? pos.avgEntryPrice * (1 + bepBufferPct / 100)
                : pos.avgEntryPrice * (1 - bepBufferPct / 100)
            )
          );
          pos.breakEvenPrice = pos.hardSlPrice;
          pos.slDescription = `Auto-BEP Impas (Risk-Free +${bepBufferPct}% @ $${formatCryptoPrice(pos.hardSlPrice)})`;
          logger.log(
            'SUCCESS',
            `🛡️ [SMART MONEY AUTO-BEP] ${pos.symbol}: Floating profit menyentuh trigger BEP $${formatCryptoPrice(pos.bepTriggerPrice)}! Hard SL digeser ke titik impas + buffer ${bepBufferPct}% di $${formatCryptoPrice(pos.hardSlPrice)} (Risk-Free Trade).`,
            pos.symbol
          );
          telegram.notifyAutoBep(pos.symbol, pos.avgEntryPrice, pos.hardSlPrice, pos.unrealizedPnl, bepBufferPct);
          this.persistState();
        }
      }

      // Evaluasi Jalur Khusus Posisi LONG (Momentum / Squeeze)
      const isLiveWatch = this.config.tradingMode === 'LIVE' && pos.strategyType !== 'MOMENTUM_LONG';
      const minSlAgeMs = isLiveWatch ? 1500 : 0;
      const minTpAgeMs = isLiveWatch ? 1000 : 0;
      if (isLong) {
        pos.highestPrice = Math.max(pos.highestPrice || currentPrice, currentPrice);
        const slAgeMs = Date.now() - pos.openedAt;

        // A. Hard Stop Loss & Auto-BEP untuk LONG
        if (currentPrice <= pos.hardSlPrice && (pos.isAutoBepDone || slAgeMs >= minSlAgeMs)) {
          if (pos.isAutoBepDone) {
            const isLadder = (pos.ladderStepIndex || 0) > 0;
            if (isLadder) {
              const timeSinceLadderMs = Date.now() - (pos.lastLadderStepAt || 0);
              // Grace period: beri ruang bernapas minimal 15 detik pasca eksekusi ladder step
              if (timeSinceLadderMs < 15000) {
                continue;
              }
              // Anti-wick debounce: harga harus bertahan di bawah hardSlPrice minimal 3 detik
              if (!pos.ladderBepPendingSince) {
                pos.ladderBepPendingSince = Date.now();
                continue;
              }
              if (Date.now() - pos.ladderBepPendingSince < 3000) {
                continue;
              }
            }

            const exitReason = isLadder ? 'LADDER_BEP' : 'BEP_DEFENSE';
            const bepBufferPct = pos.strategyType === 'SMART_MONEY'
              ? (this.config.smartMoney?.autoBepBufferPct ?? 0.3)
              : 0.08;
            logger.log(
              'INFO',
              isLadder
                ? `🪜 [LADDER BEP TRIGGERED] ${pos.symbol}: Harga kembali ke titik impas ladder ${formatCryptoPrice(pos.hardSlPrice)}. Posisi LONG ditutup impas (+buffer ${bepBufferPct}%)!`
                : `🛡️ [BEP DEFENSE TRIGGERED] ${pos.symbol}: Harga kembali ke BEP ${formatCryptoPrice(pos.hardSlPrice)}. Posisi LONG ditutup impas (+buffer ${bepBufferPct}%)!`,
              pos.symbol
            );
            this.closePosition(pos, exitReason, currentPrice);
          } else {
            logger.log(
              'WARN',
              `🛑 [LONG HARD SL TRIGGERED] ${pos.symbol}: Harga ${formatCryptoPrice(currentPrice)} <= Hard SL ${formatCryptoPrice(pos.hardSlPrice)} (Avg Entry: ${formatCryptoPrice(pos.avgEntryPrice)}, SL%: ${(((pos.hardSlPrice - pos.avgEntryPrice) / pos.avgEntryPrice) * 100).toFixed(2)}%)`,
              pos.symbol
            );
            this.closePosition(pos, 'HARD_STOP_LOSS', currentPrice);
          }
          continue;
        } else if (pos.ladderBepPendingSince && currentPrice > pos.hardSlPrice) {
          pos.ladderBepPendingSince = undefined;
        }

        // B. Evaluasi Take Profit & Trailing TP untuk LONG
        const isSmLong = pos.strategyType === 'SMART_MONEY';
        const isAntiMartingaleLong = pos.strategyType === 'WICK_SNIPER_ANTI_MARTINGALE';
        const longCfg = this.config.momentumLong;
        const smCfg = this.config.smartMoney || this.getDefaultSmartMoneyConfig();
        const trailingEnabled = isSmLong
          ? (smCfg.trailingTpEnabled !== false)
          : isAntiMartingaleLong
            ? !!this.config.exit.trailingTpEnabled
            : (longCfg?.trailingTpEnabled !== false);
        const profitPct = ((currentPrice - pos.avgEntryPrice) / pos.avgEntryPrice) * 100;
        const isLadderSmLong = isSmLong && (smCfg.ladderExitEnabled ?? ((smCfg.entryLayers || 1) > 1));
        const isLadderAntiMartingaleLong = isAntiMartingaleLong && !!this.config.exit?.antiMartingaleAutoLadderEnabled && (this.isAntiMartingaleLadderActive() || !!pos.isLadderActive || (pos.ladderStepIndex || 0) > 0);
        const isLadderWickLong = !isSmLong && !isAntiMartingaleLong && !!this.config.exit?.ladderExitEnabled;
        const isLadderLong = isLadderSmLong || isLadderAntiMartingaleLong || isLadderWickLong;
        pos.isLadderActive = isLadderLong;

        if (isLadderLong) {
          const totalSteps = isSmLong
            ? Math.max(2, Math.min(6, smCfg.ladderSteps || 4))
            : isAntiMartingaleLong
              ? Math.max(2, Math.min(6, pos.totalLadderSteps || this.config.exit?.antiMartingaleLadderSteps || 2))
              : Math.max(2, Math.min(6, this.config.exit?.ladderSteps || 3));
          pos.totalLadderSteps = totalSteps;
          const currentStep = (pos.ladderStepIndex || 0) + 1;
          const stepTargetPrice = this.getLadderTargetPrice(pos, currentStep, totalSteps);
          pos.targetTpPrice = stepTargetPrice;
          pos.targetTp2Price = this.getLadderTargetPrice(pos, Math.min(totalSteps, currentStep + 1), totalSteps);

          const ladderAgeMs = pos.lastLadderStepAt ? (Date.now() - pos.lastLadderStepAt) : slAgeMs;
          const minLongLadderWaitMs = pos.lastLadderStepAt ? 1000 : minTpAgeMs;
          if (currentPrice >= stepTargetPrice && currentPrice > pos.avgEntryPrice && ladderAgeMs >= minLongLadderWaitMs) {
            if (currentStep >= totalSteps && trailingEnabled) {
              if (!pos.trailingTpActive) {
                pos.trailingTpActive = true;
                pos.trailingRunnerPrice = currentPrice;
                logger.log('INFO', `🚀 [LADDER TRAILING AKTIF] ${pos.symbol} LONG: Tangga terakhir (${totalSteps}/${totalSteps}) tercapai @ ${formatCryptoPrice(currentPrice)} (+${profitPct.toFixed(2)}%). Mengaktifkan Trailing Runner memburu puncak...`, pos.symbol);
                if (isAntiMartingaleLong && this.config.tradingMode === 'LIVE') {
                  if (pos.tpOrderId) binanceFutures.cancelOrder(pos.symbol, pos.tpOrderId).catch(() => {});
                  pos.lastTpOrderId = pos.tpOrderId || pos.lastTpOrderId;
                  pos.tpOrderId = undefined;
                }
              }
            } else {
              const executed = await this.executeLadderStep(pos, currentPrice, currentStep, totalSteps);
              if (executed) continue;
            }
          }
        } else if (!isAntiMartingaleLong) {
          // 1. Dual Stage TP: Eksekusi TP 1 (Tutup Partial & Kunci BEP) saat menyentuh target TP awal
          if (this.config.exit.partialTpEnabled && !pos.partialTpDone && currentPrice >= pos.targetTpPrice && currentPrice > pos.avgEntryPrice && slAgeMs >= minTpAgeMs) {
            const executed = await this.executeStage1PartialTp(pos, currentPrice);
            if (executed) continue;
          }

          // 2. Jika Stage 1 Partial TP sudah selesai dan harga menyentuh target Stage 2 TP:
          if (this.config.exit.partialTpEnabled && pos.partialTpDone) {
            if (currentPrice >= pos.targetTpPrice && slAgeMs >= minTpAgeMs) {
              if (!trailingEnabled) {
                logger.log('SUCCESS', `🎯 [STAGE 2 TP HIT] ${pos.symbol} LONG: Target TP2 tercapai di ${formatCryptoPrice(currentPrice)}. Menutup 100% sisa posisi!`, pos.symbol);
                this.closePosition(pos, 'TAKE_PROFIT', currentPrice);
                continue;
              }
            }
          }
        }

        if (!isLadderLong || pos.trailingTpActive) {
          if (trailingEnabled) {
            const activationPct = isSmLong
              ? (this.config.smartMoney?.takeProfitPct ?? 1.5)
              : isAntiMartingaleLong
                ? (this.config.exit.takeProfitPct ?? 3.0)
                : (longCfg?.trailingActivationPct ?? 1.5);
            const callbackPct = isSmLong
              ? (this.config.smartMoney?.trailingCallbackPct ?? 0.3)
              : isAntiMartingaleLong
                ? (this.config.exit.trailingCallbackPct || 0.4)
                : (longCfg?.trailingCallbackPct ?? 0.8);

            const shouldActivateTrailing = isAntiMartingaleLong
              ? (currentPrice >= pos.targetTpPrice && currentPrice > pos.avgEntryPrice)
              : (profitPct >= activationPct || currentPrice >= pos.targetTpPrice);

            if (!pos.trailingTpActive && slAgeMs >= minTpAgeMs && shouldActivateTrailing) {
              pos.trailingTpActive = true;
              pos.trailingRunnerPrice = currentPrice;
              logger.log(
                'INFO',
                `🚀 [LONG TRAILING AKTIF] ${pos.symbol}: Profit awal +${profitPct.toFixed(2)}% tercapai di $${formatCryptoPrice(currentPrice)}. Mengaktifkan Trailing Runner memburu puncak...`,
                pos.symbol
              );
              if (isAntiMartingaleLong && this.config.tradingMode === 'LIVE') {
                if (pos.tpOrderId) binanceFutures.cancelOrder(pos.symbol, pos.tpOrderId).catch(() => {});
                pos.lastTpOrderId = pos.tpOrderId || pos.lastTpOrderId;
                pos.tpOrderId = undefined;
              }
            }

            if (pos.trailingTpActive) {
              pos.trailingRunnerPrice = Math.max(pos.trailingRunnerPrice || currentPrice, currentPrice);
              const dropPct = ((pos.trailingRunnerPrice - currentPrice) / pos.trailingRunnerPrice) * 100;
              // Gembok profit: Wajib minimal menutupi fee roundtrip (+0.3% atau 1.5x callback)
              const minSecureMult = isAntiMartingaleLong ? (1 + Math.max(0.4, callbackPct * 1.5) / 100) : 1.003;
              const minSecurePrice = pos.avgEntryPrice * minSecureMult;

              if (isAntiMartingaleLong && currentPrice < minSecurePrice) {
                logger.log(
                  'WARN',
                  `🛡️ [LONG TRAILING RE-ANCHOR GUARD] ${pos.symbol}: Pullback tajam menembus floor aman ($${formatCryptoPrice(currentPrice)} < $${formatCryptoPrice(minSecurePrice)}). Trailing distandbykan & Limit TP dipasang ulang di Binance.`,
                  pos.symbol
                );
                pos.trailingTpActive = false;
                pos.trailingRunnerPrice = undefined;
                pos.peakPnlPct = 0;
                if (this.config.tradingMode === 'LIVE') {
                  this.syncLiveTakeProfitOrder(pos).catch(() => {});
                }
                continue;
              }

              if (dropPct >= callbackPct && currentPrice >= minSecurePrice) {
                logger.log(
                  'SUCCESS',
                  `🎯 [LONG TRAILING TP HIT] ${pos.symbol}: Pullback -${dropPct.toFixed(2)}% dari puncak $${formatCryptoPrice(pos.trailingRunnerPrice)} ➜ Mengamankan profit di $${formatCryptoPrice(currentPrice)} (+${profitPct.toFixed(2)}%)!`,
                  pos.symbol
                );
                const isLadder = (pos.ladderStepIndex || 0) > 0;
                this.closePosition(pos, isLadder ? 'LADDER_TP' : 'TRAILING_TP', currentPrice);
                continue;
              }
            }
          } else if (!isLadderLong) {
            if (currentPrice >= pos.targetTpPrice && slAgeMs >= minTpAgeMs) {
              this.closePosition(pos, 'TAKE_PROFIT', currentPrice);
              continue;
            }
          }
        }

        // C. Batas Waktu Hold Maksimum untuk LONG (Hanya untuk MOMENTUM_LONG; Anti-Martingale memakai checkTimeLimitsAndTrailing)
        if (!isSmLong && !isAntiMartingaleLong) {
          const maxHoldMin = longCfg?.maxHoldMinutes ?? 60;
          if (Date.now() - pos.openedAt >= maxHoldMin * 60 * 1000) {
            logger.log(
              'INFO',
              `⏰ [LONG TIME LIMIT] ${pos.symbol}: Batas waktu hold ${maxHoldMin}m tercapai. Menutup posisi di $${formatCryptoPrice(currentPrice)}.`,
              pos.symbol
            );
            this.closePosition(pos, 'TIME_LIMIT_EXIT', currentPrice);
            continue;
          }
        }

        // Selesai evaluasi LONG, lewati evaluasi SHORT di bawah
        continue;
      }

      // 4. Evaluasi Kondisi Exit untuk SHORT:
      // A. HARD STOP LOSS (Proteksi Runaway Pump)
      // Mode PAPER dievaluasi seketika (0ms); Mode LIVE diberi settle singkat agar order awal tersinkron
      const slAgeMs = Date.now() - pos.openedAt;
      if (currentPrice >= pos.hardSlPrice && (pos.partialTpDone || pos.isAutoBepDone || slAgeMs >= minSlAgeMs)) {
        if (pos.partialTpDone || pos.isAutoBepDone) {
          const isLadder = (pos.ladderStepIndex || 0) > 0;
          if (isLadder) {
            const timeSinceLadderMs = Date.now() - (pos.lastLadderStepAt || 0);
            if (timeSinceLadderMs < 15000) {
              continue;
            }
            if (!pos.ladderBepPendingSince) {
              pos.ladderBepPendingSince = Date.now();
              continue;
            }
            if (Date.now() - pos.ladderBepPendingSince < 3000) {
              continue;
            }
          }

          const exitReason = isLadder ? 'LADDER_BEP' : 'BEP_DEFENSE';
          const bepBufferPct = pos.strategyType === 'SMART_MONEY'
            ? (this.config.smartMoney?.autoBepBufferPct ?? 0.3)
            : (this.config.exit.bepBufferPct ?? 0.08);
          logger.log(
            'INFO',
            isLadder
              ? `🪜 [LADDER BEP TRIGGERED] ${pos.symbol}: Harga kembali ke titik impas ladder ${pos.hardSlPrice.toFixed(6)}. Posisi SHORT ditutup impas (+buffer ${bepBufferPct}%)!`
              : `🛡️ [BEP PROTECTION TRIGGERED] ${pos.symbol}: Harga kembali ke BEP ${pos.hardSlPrice.toFixed(6)}. Posisi SHORT ditutup impas (+buffer ${bepBufferPct}%)!`,
            pos.symbol
          );
          this.closePosition(pos, exitReason, currentPrice);
        } else {
          logger.log(
            'WARN',
            `🛑 [HARD SL TRIGGERED] ${pos.symbol}: Harga ${currentPrice} >= Hard SL ${pos.hardSlPrice.toFixed(6)} (Avg Entry: ${pos.avgEntryPrice.toFixed(6)}, SL%: ${((pos.hardSlPrice / pos.avgEntryPrice - 1) * 100).toFixed(2)}%, Umur: ${(slAgeMs / 1000).toFixed(1)}s)`,
            pos.symbol
          );
          this.closePosition(pos, 'HARD_STOP_LOSS', currentPrice);
        }
        continue;
      } else if (pos.ladderBepPendingSince && currentPrice < pos.hardSlPrice) {
        pos.ladderBepPendingSince = undefined;
      }

      if (this.shouldEarlyExitMomentum(pos, recentSamples)) {
        const lossAmt = Math.abs((pos.avgEntryPrice - currentPrice) * pos.totalQty);
        const lossPct = ((currentPrice - pos.avgEntryPrice) / pos.avgEntryPrice) * 100;
        const requiredSamples = Math.max(2, this.config.exit.earlyExitMinBullishCandles || 3);
        logger.log(
          'WARN',
          `⚠️ [EARLY MOMENTUM EXIT] ${pos.symbol}: Memotong posisi lebih awal (-${lossPct.toFixed(2)}% / -$${lossAmt.toFixed(2)})! Terdeteksi ${requiredSamples} tick bullish berturut-turut di atas entry. Menyelamatkan modal sebelum menabrak Hard SL (+${this.config.exit.hardStopLossPct}%).`,
          pos.symbol
        );
        this.closePosition(pos, 'EARLY_MOMENTUM_EXIT', currentPrice);
        continue;
      }

      // B. TAKE PROFIT PULLBACK (DILENGKAPI STAGE 1 PARTIAL TP & BEP PROTECTION & LADDER UNWINDING)
      // Jika Trailing TP sedang aktif, serahkan seluruh evaluasi runner ke Section C
      if (pos.trailingTpActive) {
        // Biarkan Section C menangani trailing runner & callback
      } else {
        const tradeAgeMs = Date.now() - pos.openedAt;
        const isSmPos = pos.strategyType === 'SMART_MONEY';
        const smCfg = this.config.smartMoney || this.getDefaultSmartMoneyConfig();
        const isLadderSmShort = isSmPos && (smCfg.ladderExitEnabled ?? ((smCfg.entryLayers || 1) > 1));
        const isLadderWickShort = !isSmPos && !!this.config.exit?.ladderExitEnabled;
        const isLadderShort = isLadderSmShort || isLadderWickShort;
        pos.isLadderActive = isLadderShort;

        if (isLadderShort) {
          const totalSteps = isSmPos
            ? Math.max(2, Math.min(6, smCfg.ladderSteps || 4))
            : Math.max(2, Math.min(6, this.config.exit?.ladderSteps || 3));
          pos.totalLadderSteps = totalSteps;
          const currentStep = (pos.ladderStepIndex || 0) + 1;
          const stepTargetPrice = this.getLadderTargetPrice(pos, currentStep, totalSteps);
          pos.targetTpPrice = stepTargetPrice;

          const ladderAgeMs = pos.lastLadderStepAt ? (Date.now() - pos.lastLadderStepAt) : tradeAgeMs;
          const minLadderWaitMs = pos.lastLadderStepAt ? 1000 : minTpAgeMs;
          if (currentPrice <= stepTargetPrice && currentPrice < pos.avgEntryPrice && ladderAgeMs >= minLadderWaitMs) {
            const trailingAllowed = isSmPos
              ? (smCfg.trailingTpEnabled !== false)
              : !!this.config.exit?.trailingTpEnabled;
            if (currentStep >= totalSteps && trailingAllowed) {
              if (!pos.trailingTpActive) {
                pos.trailingTpActive = true;
                pos.trailingRunnerPrice = currentPrice;
                logger.log(
                  'INFO',
                  `🚀 [LADDER TRAILING AKTIF] ${pos.symbol} SHORT: Tangga terakhir (${totalSteps}/${totalSteps}) tercapai @ ${formatCryptoPrice(currentPrice)}. Mengaktifkan Trailing Runner untuk memburu profit lebih dalam...`,
                  pos.symbol
                );
                if (pos.tpOrderId) binanceFutures.cancelOrder(pos.symbol, pos.tpOrderId).catch(() => {});
                if (pos.tp2OrderId) binanceFutures.cancelOrder(pos.symbol, pos.tp2OrderId).catch(() => {});
                pos.lastTpOrderId = pos.tpOrderId || pos.tp2OrderId || pos.lastTpOrderId;
                pos.tpOrderId = undefined;
                pos.tp2OrderId = undefined;
              }
              continue;
            }

            const executed = await this.executeLadderStep(pos, currentPrice, currentStep, totalSteps);
            if (executed) continue;
          }
        } else if (currentPrice <= pos.targetTpPrice && currentPrice < pos.avgEntryPrice && tradeAgeMs >= minTpAgeMs) {
          // 1. Dual Stage TP: Eksekusi TP 1 (Tutup Partial & Kunci BEP) saat menyentuh target TP awal
          if (this.config.exit.partialTpEnabled && !pos.partialTpDone && pos.totalQty > 0) {
            const executed = await this.executeStage1PartialTp(pos, currentPrice);
            if (executed) continue;
          }

          // 2. Jika Stage 1 Partial TP sudah selesai dan harga menyentuh target Stage 2 TP: Tutup sisa posisi!
          if (this.config.exit.partialTpEnabled && pos.partialTpDone) {
            const trailingAllowed = isSmPos
              ? (this.config.smartMoney?.trailingTpEnabled !== false)
              : this.config.exit.trailingTpEnabled;
            if (trailingAllowed) {
              pos.trailingTpActive = true;
              pos.trailingRunnerPrice = Math.min(pos.trailingRunnerPrice || currentPrice, currentPrice);
              continue;
            }
            logger.log(
              'SUCCESS',
              `🎯 [STAGE 2 TP TERPENUHI] ${pos.symbol} SHORT: Target TP Tahap 2 tercapai di ${formatCryptoPrice(currentPrice)} (<= ${formatCryptoPrice(pos.targetTpPrice)}). Menutup 100% sisa posisi...`,
              pos.symbol
            );
            this.closePosition(pos, 'TAKE_PROFIT', currentPrice);
            continue;
          }

          const trailingAllowed = isSmPos
            ? (this.config.smartMoney?.trailingTpEnabled !== false)
            : this.config.exit.trailingTpEnabled;
          if (trailingAllowed) {
            if (!pos.trailingTpActive) {
              pos.trailingTpActive = true;
              pos.trailingRunnerPrice = currentPrice;
              logger.log(
                'INFO',
                `🚀 [TRAILING TP AKTIF] ${pos.symbol}: Target TP awal (${formatCryptoPrice(pos.targetTpPrice)}) tercapai di ${formatCryptoPrice(currentPrice)}. Mengaktifkan Trailing Runner untuk memburu profit lebih dalam...`,
                pos.symbol
              );
              if (pos.tpOrderId) binanceFutures.cancelOrder(pos.symbol, pos.tpOrderId).catch(() => {});
              if (pos.tp2OrderId) binanceFutures.cancelOrder(pos.symbol, pos.tp2OrderId).catch(() => {});
              pos.lastTpOrderId = pos.tpOrderId || pos.tp2OrderId || pos.lastTpOrderId;
              pos.tpOrderId = undefined;
              pos.tp2OrderId = undefined;
            }
            continue;
          }

          this.closePosition(pos, pos.isBepDefenseActive ? 'BEP_DEFENSE' : 'TAKE_PROFIT', currentPrice);
          continue;
        }
      }

      // C. TRAILING TAKE PROFIT (DILENGKAPI GEMBOK PROFIT ANTI-MINUS & ANTI-SLIPPAGE)
      const trailingAgeMs = Date.now() - pos.openedAt;
      const isSmShort = pos.strategyType === 'SMART_MONEY';
      const isTrailingActive = isSmShort
        ? (this.config.smartMoney?.trailingTpEnabled !== false && pos.trailingTpActive)
        : (this.config.exit.trailingTpEnabled && pos.trailingTpActive);
      if (isTrailingActive && trailingAgeMs >= minTpAgeMs) {
        // Catat titik harga terendah runner (profit terdalam untuk posisi SHORT)
        pos.trailingRunnerPrice = Math.min(pos.trailingRunnerPrice || currentPrice, currentPrice);

        // Batas Harga Maksimum Aman (Profit Floor):
        // Wajib minimal 0.6% di bawah avgEntryPrice (menutupi fee roundtrip taker + buffer slippage pantulan wick)
        const effectiveCallbackPct = isSmShort
          ? (this.config.smartMoney?.trailingCallbackPct ?? 0.3)
          : (this.config.exit.trailingCallbackPct || 0.4);
        const minRequiredProfitPct = Math.max(0.6, effectiveCallbackPct * 1.5);
        const safeTrailingMaxPrice = pos.avgEntryPrice * (1 - minRequiredProfitPct / 100);

        // PROTEKSI 1: Jika pantulan harga memantul naik mendekati BEP (di atas batas aman), DILARANG tutup rugi!
        // Segera batalkan mode trailing dan pasang kembali Limit TP Maker di Binance agar posisi tetap terjaga dalam jaring
        if (currentPrice > safeTrailingMaxPrice) {
          if (pos.partialTpDone) {
            logger.log(
              'INFO',
              `🛡️ [TRAILING PROFIT FLOOR] ${pos.symbol}: Pantulan harga mendekati floor aman ($${formatCryptoPrice(currentPrice)} > $${formatCryptoPrice(safeTrailingMaxPrice)}). Mengamankan sisa posisi runner sebelum tersentuh Auto BEP.`,
              pos.symbol
            );
            this.closePosition(pos, 'TRAILING_TP', currentPrice);
            continue;
          }
          logger.log(
            'WARN',
            `🛡️ [TRAILING RE-ANCHOR GUARD] ${pos.symbol}: Pantulan harga mendekati BEP ($${currentPrice.toFixed(6)} > batas aman $${safeTrailingMaxPrice.toFixed(6)}). Trailing TP distandbykan & Limit TP dipasang kembali di Binance agar posisi tetap aman dalam jaring.`,
            pos.symbol
          );
          pos.trailingTpActive = false;
          pos.trailingRunnerPrice = undefined;
          pos.peakPnlPct = 0;
          if (this.config.tradingMode === 'LIVE') {
            this.syncLiveTakeProfitOrder(pos).catch(() => {});
          }
          continue;
        }

        // PROTEKSI 2: Hitung callback dari titik terendah riil
        const callbackPct = effectiveCallbackPct;
        const bouncePct = ((currentPrice - pos.trailingRunnerPrice) / pos.trailingRunnerPrice) * 100;

        if (bouncePct >= callbackPct && currentPrice <= safeTrailingMaxPrice) {
          logger.log(
            'SUCCESS',
            `🎯 [TRAILING TP HIT] ${pos.symbol}: Memantul +${bouncePct.toFixed(2)}% dari harga terendah $${pos.trailingRunnerPrice.toFixed(6)} ➜ Mengamankan profit di $${currentPrice.toFixed(6)} (Cuan aman di bawah batas $${safeTrailingMaxPrice.toFixed(6)}).`,
            pos.symbol
          );
          const isLadder = (pos.ladderStepIndex || 0) > 0;
          this.closePosition(pos, isLadder ? 'LADDER_TP' : 'TRAILING_TP', currentPrice);
          continue;
        }
      }
    }

    // 5. Evaluasi Total Floating Profit Target (Portfolio TP):
    // Jika akumulasi floating profit seluruh koin mencapai target (default 10% dari total margin),
    // tutup seluruh posisi yang sudah profit minimal 0.5% pergerakan harga. Posisi < 0.5% / loss dibiarkan.
    this.evaluatePortfolioTakeProfit().catch(() => {});
  }

  /**
   * Evaluasi Total Floating Profit Target (Portfolio TP)
   * Jika total floating profit seluruh koin mencapai target % (default 10% dari total margin),
   * bot menutup seluruh posisi yang sedang profit minimal 0.5% pergerakan harga.
   * Posisi dengan profit di bawah 0.5% atau yang sedang loss dibiarkan tetap berjalan.
   */
  private async evaluatePortfolioTakeProfit() {
    if (this.activePositions.size === 0) return;
    if (this.config.exit.portfolioTpEnabled === false) return;

    const targetPct = this.config.exit.portfolioTpTargetPct ?? 10.0;
    const minPriceProfitPct = this.config.exit.portfolioTpMinProfitPct ?? 0.5;

    let totalFloatingPnl = 0;
    let totalActiveMargin = 0;
    const eligiblePositions: Array<{ pos: ActivePosition; priceProfitPct: number }> = [];

    for (const pos of this.activePositions.values()) {
      if (pos.status === 'CLOSING' || pos.status === 'CLOSED') continue;
      totalFloatingPnl += (pos.unrealizedPnl || 0);
      totalActiveMargin += (pos.totalMarginUsed || 0);

      const isLong = pos.side === 'LONG';
      const price = pos.currentPrice || pos.avgEntryPrice;
      const priceProfitPct = isLong
        ? ((price - pos.avgEntryPrice) / pos.avgEntryPrice) * 100
        : ((pos.avgEntryPrice - price) / pos.avgEntryPrice) * 100;

      if (priceProfitPct >= minPriceProfitPct) {
        eligiblePositions.push({ pos, priceProfitPct });
      }
    }

    if (totalActiveMargin <= 0) return;
    const totalFloatingPct = (totalFloatingPnl / totalActiveMargin) * 100;

    if (totalFloatingPct >= targetPct && eligiblePositions.length > 0) {
      logger.log(
        'SUCCESS',
        `🎯 [TOTAL FLOATING TP TARGET] Total floating profit seluruh koin mencapai +${totalFloatingPct.toFixed(2)}% (Target: +${targetPct}% | Floating PnL: $${totalFloatingPnl.toFixed(2)} / Total Margin: $${totalActiveMargin.toFixed(2)}). Menutup ${eligiblePositions.length} posisi yang profit >= ${minPriceProfitPct}% pergerakan harga!`
      );

      for (const item of eligiblePositions) {
        if (this.closingSymbols.has(item.pos.symbol) || item.pos.status === 'CLOSING' || item.pos.status === 'CLOSED') {
          continue;
        }
        logger.log(
          'SUCCESS',
          `🎯 [PORTFOLIO TP CLOSE] ${item.pos.symbol} (${item.pos.side}): Mengamankan profit harga +${item.priceProfitPct.toFixed(2)}% (PnL: +$${(item.pos.unrealizedPnl || 0).toFixed(2)}) saat total floating profit portfolio +${totalFloatingPct.toFixed(2)}%. Posisi lain di bawah ${minPriceProfitPct}% atau yang sedang loss tetap dibiarkan berjalan.`,
          item.pos.symbol
        );
        this.closePosition(item.pos, 'TOTAL_PROFIT_TARGET', item.pos.currentPrice);
      }
    }
  }

  private shouldEarlyExitMomentum(pos: ActivePosition, samples: { price: number; time: number }[]): boolean {
    if (pos.strategyType === 'SMART_MONEY') return false;
    const exitCfg = this.config.exit;
    if (!exitCfg.earlyExitMomentumEnabled || pos.partialTpDone || samples.length < 2) return false;
    if (pos.currentPrice <= pos.avgEntryPrice) return false;

    // Hanya trigger jika unrealized loss sudah >= ambang batas perjalanan ke Hard SL
    // Mencegah early exit prematur saat posisi baru sedikit di atas entry & masih bisa recovery
    const lossPct = ((pos.currentPrice - pos.avgEntryPrice) / pos.avgEntryPrice) * 100;
    const minLossRatio = (exitCfg.earlyExitMinLossSlPct !== undefined ? exitCfg.earlyExitMinLossSlPct : 60) / 100;
    const slThreshold = (exitCfg.hardStopLossPct || 4.5) * minLossRatio;
    if (lossPct < slThreshold) return false;

    const installedLayerCount = pos.layers.filter((layer) => layer.status !== 'CANCELLED').length;
    const filledLayerCount = pos.layers.filter((layer) => layer.status === 'FILLED').length;
    const minLayersRatio = (exitCfg.earlyExitMinLayersPct !== undefined ? exitCfg.earlyExitMinLayersPct : 60) / 100;
    const minimumFilledLayers = Math.max(1, Math.ceil(installedLayerCount * minLayersRatio));
    if (installedLayerCount === 0 || filledLayerCount < minimumFilledLayers) return false;

    const requiredSamples = Math.max(2, exitCfg.earlyExitMinBullishCandles || 5);
    if (samples.length < requiredSamples) return false;
    const window = samples.slice(-requiredSamples);
    const rising = window.every((sample, index) => index === 0 || sample.price > window[index - 1].price);
    const risePct = ((window[window.length - 1].price - window[0].price) / window[0].price) * 100;
    return rising && risePct >= (exitCfg.earlyExitMinRisePct || 1.5);
  }

  /**
   * Menghitung target TP (baik TP normal maupun BEP Defense darurat jika terisi cepat / penuh)
   */
  private calculatePositionTpPrices(pos: ActivePosition): { targetTpPrice: number; targetTp2Price: number; isBepActive: boolean; bepReason?: string } {
    const exitCfg = this.config.exit;
    const totalConfiguredLayers = this.config.grid.totalLayers || 6;
    const filledLayersCount = (pos.layers || []).filter((l) => l.status === 'FILLED').length;
    const tradeAgeSeconds = (Date.now() - pos.openedAt) / 1000;

    const bepDefenseActive = exitCfg.bepDefenseEnabled !== false; // Default aktif demi keselamatan modal
    const finalLayerDefenseActive = exitCfg.bepFinalLayerEnabled !== false; // Proteksi saat layer akhir / tanpa jaring tersisa
    const totalLayersCount = (pos.layers && pos.layers.length > 0) ? pos.layers.length : totalConfiguredLayers;
    const pendingLayersCount = (pos.layers || []).filter((l) => l.status === 'PENDING').length;

    // Ambang batas layer statis: jika 0 atau tidak diset, pemicu statis dinonaktifkan (hanya aktif saat Velocity Shock kilat)
    const maxLayersThreshold = exitCfg.bepMaxLayersTrigger && exitCfg.bepMaxLayersTrigger > 0
      ? exitCfg.bepMaxLayersTrigger
      : 0;

    // Batas waktu & minimal layer untuk deteksi Velocity Shock
    const fastFillSeconds = exitCfg.bepFastFillSeconds || 120;
    const fastFillMinLayers = exitCfg.bepFastFillMinLayers && exitCfg.bepFastFillMinLayers > 0
      ? exitCfg.bepFastFillMinLayers
      : Math.max(2, Math.ceil(totalConfiguredLayers * 0.65)); // Default adaptif: 65% dari total layer

    const bepBufferPct = exitCfg.bepBufferPct ?? 0.10;

    let isBep = false;
    let reason = '';

    const isAntiMartingale = pos.strategyType === 'WICK_SNIPER_ANTI_MARTINGALE';

    if (pos.strategyType !== 'SMART_MONEY' && !isAntiMartingale && bepDefenseActive && !pos.partialTpDone) {
      // Kondisi 1 (Prioritas Utama): Proteksi Layer Terakhir / Jaring Habis (Tanpa Jaring Pengaman Tersisa)
      const isFinalLayer = totalLayersCount > 1 && (filledLayersCount >= totalLayersCount || (pendingLayersCount === 0 && filledLayersCount > 0));
      if (finalLayerDefenseActive && isFinalLayer) {
        isBep = true;
        reason = `Layer Terakhir Terisi (${filledLayersCount}/${totalLayersCount}) - Jaring Habis: Prioritas BEP Pengaman Modal`;
      }
      // Kondisi 2: Ambang Batas Layer Statis (jika user menentukan layer spesifik lebih awal, misal layer 4)
      else if (maxLayersThreshold > 0 && filledLayersCount >= maxLayersThreshold) {
        isBep = true;
        reason = `Kapasitas Jaring Terpenuhi (${filledLayersCount}/${totalConfiguredLayers} Layer)`;
      }
      // Kondisi 3: Kecepatan Pengisian Ekstrem (Velocity Shock)
      else if (exitCfg.bepFastFillEnabled !== false && tradeAgeSeconds <= fastFillSeconds && filledLayersCount >= fastFillMinLayers) {
        isBep = true;
        reason = `Velocity Shock: ${filledLayersCount}/${totalConfiguredLayers} Layer tertelan kilat dlm ${Math.round(tradeAgeSeconds)}s (Batas: ${fastFillSeconds}s)`;
      }
    }

    if (isBep) {
      // JAMINAN PASTI NET PROFIT >= 0 (TIDAK BOLEH MINUS FEE):
      // Untuk posisi SHORT, harga exit BUY harus turun minimal sebesar komisi round-trip.
      // Untuk posisi LONG, harga exit SELL harus naik minimal sebesar komisi round-trip.
      const effectiveBufferPct = Math.max(0.08, bepBufferPct || 0.10);
      const isLong = pos.side === 'LONG';
      const safeBufferPrice = isLong
        ? pos.avgEntryPrice * (1 + effectiveBufferPct / 100)
        : pos.avgEntryPrice * (1 - effectiveBufferPct / 100);

      // Jika Binance menyediakan breakEvenPrice riil, pastikan tidak merugikan terhadap safeBufferPrice
      let bepTarget = safeBufferPrice;
      if (pos.breakEvenPrice && pos.breakEvenPrice > 0) {
        if (isLong && pos.breakEvenPrice > pos.avgEntryPrice) {
          bepTarget = Math.max(safeBufferPrice, pos.breakEvenPrice);
        } else if (!isLong && pos.breakEvenPrice < pos.avgEntryPrice) {
          bepTarget = Math.min(safeBufferPrice, pos.breakEvenPrice);
        }
      }

      return { targetTpPrice: bepTarget, targetTp2Price: bepTarget, isBepActive: true, bepReason: reason };
    }

    if (pos.strategyType === 'SMART_MONEY') {
      const isLong = pos.side === 'LONG';
      const smCfg = this.config.smartMoney || this.getDefaultSmartMoneyConfig();
      const exitCfg = this.config.exit;
      const isLadderActive = smCfg.ladderExitEnabled ?? ((smCfg.entryLayers || 1) > 1);

      if (isLadderActive) {
        const totalSteps = Math.max(2, Math.min(6, smCfg.ladderSteps || 4));
        const currentStep = Math.min(totalSteps, (pos.ladderStepIndex || 0) + 1);
        const baseTpPct = smCfg.takeProfitPct || 1.4;
        const stepMult = totalSteps === 1 ? 1.0 : (0.5 + ((currentStep - 1) / (totalSteps - 1)) * 1.0);
        const ladderTarget = parseFloat(
          binanceFutures.formatPrice(
            pos.symbol,
            isLong
              ? pos.avgEntryPrice * (1 + (baseTpPct * stepMult) / 100)
              : pos.avgEntryPrice * (1 - (baseTpPct * stepMult) / 100)
          )
        );
        return { targetTpPrice: ladderTarget, targetTp2Price: ladderTarget, isBepActive: false };
      }

      let smTp1: number;
      let smTp2: number;

      const tp2Pct = exitCfg.takeProfit2Pct && exitCfg.takeProfit2Pct > 0
        ? exitCfg.takeProfit2Pct
        : (smCfg?.takeProfitPct ? smCfg.takeProfitPct * 1.8 : 2.5);

      if (smCfg?.atrDynamicSlTpEnabled !== false && pos.atr && pos.atr > 0) {
        const tpMultiplier = smCfg?.atrTpMultiplier ?? 1.4;
        const tpDist1 = pos.atr * tpMultiplier;
        const tpDist2 = pos.atr * (tpMultiplier * 1.8);
        smTp1 = isLong ? pos.avgEntryPrice + tpDist1 : pos.avgEntryPrice - tpDist1;
        smTp2 = isLong ? pos.avgEntryPrice + tpDist2 : pos.avgEntryPrice - tpDist2;
      } else {
        const smTpPct = smCfg?.takeProfitPct || 1.4;
        smTp1 = isLong ? pos.avgEntryPrice * (1 + smTpPct / 100) : pos.avgEntryPrice * (1 - smTpPct / 100);
        smTp2 = isLong ? pos.avgEntryPrice * (1 + tp2Pct / 100) : pos.avgEntryPrice * (1 - tp2Pct / 100);
      }

      if (exitCfg.partialTpEnabled && pos.partialTpDone) {
        return { targetTpPrice: smTp2, targetTp2Price: smTp2, isBepActive: false };
      }
      return { targetTpPrice: smTp1, targetTp2Price: smTp2, isBepActive: false };
    }

    if (isAntiMartingale) {
      const tpMult = pos.paramsSnapshot?.isLowVolumeAdjusted ? (pos.paramsSnapshot.lowVolumeTpMultiplier || 1.0) : 1.0;
      const isLadder = !!this.config.exit?.antiMartingaleAutoLadderEnabled && (this.isAntiMartingaleLadderActive() || !!pos.isLadderActive || (pos.ladderStepIndex || 0) > 0);
      if (isLadder) {
        const totalSteps = Math.max(2, Math.min(6, pos.totalLadderSteps || this.config.exit?.antiMartingaleLadderSteps || 2));
        const currentStep = Math.min(totalSteps, (pos.ladderStepIndex || 0) + 1);
        const nextStep = Math.min(totalSteps, currentStep + 1);
        const ladderTarget = this.getLadderTargetPrice(pos, currentStep, totalSteps);
        const ladderTargetNext = this.getLadderTargetPrice(pos, nextStep, totalSteps);
        return { targetTpPrice: ladderTarget, targetTp2Price: ladderTargetNext, isBepActive: false };
      }
      const singleTp = pos.avgEntryPrice * (1 + (exitCfg.takeProfitPct * tpMult) / 100);
      return { targetTpPrice: singleTp, targetTp2Price: singleTp, isBepActive: false };
    }

    if (exitCfg.ladderExitEnabled) {
      const totalSteps = Math.max(2, Math.min(6, exitCfg.ladderSteps || 3));
      const currentStep = Math.min(totalSteps, (pos.ladderStepIndex || 0) + 1);
      const ladderTarget = this.getLadderTargetPrice(pos, currentStep, totalSteps);
      return { targetTpPrice: ladderTarget, targetTp2Price: ladderTarget, isBepActive: false };
    }

    const tpMult = pos.paramsSnapshot?.isLowVolumeAdjusted ? (pos.paramsSnapshot.lowVolumeTpMultiplier || 1.0) : 1.0;
    const isLong = pos.side === 'LONG';
    const normalTp1 = isLong
      ? pos.avgEntryPrice * (1 + (exitCfg.takeProfitPct * tpMult) / 100)
      : pos.avgEntryPrice * (1 - (exitCfg.takeProfitPct * tpMult) / 100);
    const tp2Pct = (exitCfg.takeProfit2Pct && exitCfg.takeProfit2Pct > 0
      ? exitCfg.takeProfit2Pct
      : exitCfg.takeProfitPct * 2) * tpMult;
    const normalTp2 = isLong
      ? pos.avgEntryPrice * (1 + tp2Pct / 100)
      : pos.avgEntryPrice * (1 - tp2Pct / 100);

    if (exitCfg.partialTpEnabled && pos.partialTpDone) {
      return { targetTpPrice: normalTp2, targetTp2Price: normalTp2, isBepActive: false };
    }

    return { targetTpPrice: normalTp1, targetTp2Price: normalTp2, isBepActive: false };
  }

  private async recalculatePositionAverage(pos: ActivePosition): Promise<void> {
    if (pos.partialTpDone) return;
    const filledLayers = pos.layers.filter((l) => l.status === 'FILLED');
    let totalNotional = 0;
    let totalQty = 0;
    let totalMargin = 0;

    for (const l of filledLayers) {
      totalNotional += l.price * l.qty;
      totalQty += l.qty;
      totalMargin += l.marginUsdt;
    }

    if (totalQty > 0) {
      pos.totalQty = parseFloat(binanceFutures.formatQty(pos.symbol, totalQty));
      pos.avgEntryPrice = totalNotional / totalQty;
      pos.totalMarginUsed = totalMargin;
      if (pos.currentPrice && pos.currentPrice > 0) {
        pos.highestPrice = pos.currentPrice;
        pos.lowestPrice = pos.currentPrice;
      }

      const exitCfg = this.config.exit;
      const tpCalc = this.calculatePositionTpPrices(pos);
      pos.targetTpPrice = tpCalc.targetTpPrice;
      pos.targetTp2Price = tpCalc.targetTp2Price;

      if (tpCalc.isBepActive && !pos.isBepDefenseActive) {
        pos.isBepDefenseActive = true;
        pos.bepDefenseReason = tpCalc.bepReason;
        logger.log(
          'WARN',
          `🛡️ [BEP DEFENSE DIAKTIFKAN] ${pos.symbol}: ${tpCalc.bepReason}. Target TP dipindahkan ke BEP ($${pos.targetTpPrice.toFixed(6)}) demi mengamankan modal dari monster pump!`,
          pos.symbol
        );
      } else if (!tpCalc.isBepActive) {
        pos.isBepDefenseActive = false;
      }

      this.recalculatePositionSl(pos);

      // Sinkronkan trigger Auto-BEP Smart Money dengan harga rata-rata baru
      if (pos.strategyType === 'SMART_MONEY' && !pos.isAutoBepDone && this.config.smartMoney?.autoBepEnabled !== false) {
        const smCfg = this.config.smartMoney;
        const isShort = pos.side === 'SHORT';
        const atrDynamic = smCfg?.atrDynamicSlTpEnabled !== false && (pos.atr || 0) > 0;
        const atrVal = pos.atr || 0;
        const tpMult = pos.paramsSnapshot?.isLowVolumeAdjusted ? (pos.paramsSnapshot.lowVolumeTpMultiplier || 1.0) : 1.0;
        if (atrDynamic) {
          const bepMult = (smCfg?.atrBepTriggerMultiplier ?? 0.6) * tpMult;
          const bepDist = atrVal * bepMult;
          pos.bepTriggerPrice = parseFloat(binanceFutures.formatPrice(
            pos.symbol,
            isShort ? pos.avgEntryPrice - bepDist : pos.avgEntryPrice + bepDist
          ));
        } else {
          const fallbackTpPct = smCfg?.takeProfitPct || 1.5;
          const triggerPct = (fallbackTpPct * 0.4) / 100;
          pos.bepTriggerPrice = parseFloat(binanceFutures.formatPrice(
            pos.symbol,
            isShort ? pos.avgEntryPrice * (1 - triggerPct) : pos.avgEntryPrice * (1 + triggerPct)
          ));
        }
      }

      if (this.config.exit.atrDynamicSlTpEnabled && (!pos.strategyType || pos.strategyType === 'WICK_SNIPER' || pos.strategyType === 'WICK_SNIPER_ANTI_MARTINGALE' || pos.strategyType === 'EXHAUSTION_SNIPER')) {
        await this.applyAtrTargetsToPosition(pos);
      }

      const recalculateTpLog = (pos.strategyType !== 'WICK_SNIPER_ANTI_MARTINGALE' && exitCfg.partialTpEnabled && !pos.partialTpDone && !pos.isBepDefenseActive)
        ? `TP1: $${formatCryptoPrice(pos.targetTpPrice)} | TP2: $${formatCryptoPrice(pos.targetTp2Price || 0)}`
        : `TP: $${formatCryptoPrice(pos.targetTpPrice)} ${pos.isBepDefenseActive ? '(MODE BEP DEFENSE)' : ''}`;

      logger.log(
        'INFO',
        `📊 [RECALCULATE AVG] ${pos.symbol}: Entry Rata-rata baru: $${formatCryptoPrice(pos.avgEntryPrice)} | Volume: ${pos.totalQty} | ${recalculateTpLog}`,
        pos.symbol
      );

      // Jika dalam mode LIVE, sinkronkan Take Profit Limit Order ke Binance
      if (this.config.tradingMode === 'LIVE') {
        await this.syncLiveTakeProfitOrder(pos).catch(() => { });
      }
    }
  }

  private recalculatePositionSl(pos: ActivePosition) {
    if (pos.partialTpDone || pos.isAutoBepDone) {
      const effectiveBufferPct = pos.strategyType === 'SMART_MONEY'
        ? (this.config.smartMoney?.autoBepBufferPct ?? 0.3)
        : (this.config.exit.bepBufferPct ?? 0.08);
      pos.hardSlPrice = pos.breakEvenPrice && pos.breakEvenPrice > 0
        ? pos.breakEvenPrice
        : (pos.side === 'LONG' ? pos.avgEntryPrice * (1 + effectiveBufferPct / 100) : pos.avgEntryPrice * (1 - effectiveBufferPct / 100));
      return;
    }

    if (pos.strategyType === 'SMART_MONEY') {
      const smCfg = this.config.smartMoney;
      const totalLayers = pos.layers?.length || 1;
      const isMicroGrid = totalLayers > 3;
      if (isMicroGrid && pos.layers && pos.layers.length > 0) {
        const lastLayer = pos.layers[pos.layers.length - 1];
        const emergencyBuffer = smCfg?.gridEmergencySlBufferPct ?? 3.0;
        pos.hardSlPrice = pos.side === 'LONG'
          ? parseFloat(binanceFutures.formatPrice(pos.symbol, lastLayer.price * (1 - emergencyBuffer / 100)))
          : parseFloat(binanceFutures.formatPrice(pos.symbol, lastLayer.price * (1 + emergencyBuffer / 100)));
        pos.slDescription = `Micro-Grid Emergency SL (${pos.side === 'LONG' ? '-' : '+'}${emergencyBuffer}% di luar Layer Terakhir #${totalLayers - 1})`;
        return;
      }
      const fallbackSl = smCfg?.stopLossPct || 1.2;
      const bufferPct = (smCfg?.structuralSlBufferPct ?? 0.3) / 100;
      const whaleEntry = pos.smartMoneyFlowStatus?.whaleAvgEntry || pos.paramsSnapshot?.whaleAvgEntry;
      const atrDynamic = smCfg?.atrDynamicSlTpEnabled !== false && (pos.atr || 0) > 0;
      const atrVal = pos.atr || 0;
      const atrSlMult = smCfg?.atrSlMultiplier ?? 1.2;

      if (smCfg?.structuralSlEnabled !== false && whaleEntry && whaleEntry > 0) {
        const staticBuffer = whaleEntry * bufferPct;
        const dynamicBuffer = atrDynamic ? (atrVal * Math.min(1.0, atrSlMult * 0.67)) : 0;
        const effectiveBuffer = Math.max(staticBuffer, dynamicBuffer);

        if (pos.side === 'SHORT') {
          const structSl = whaleEntry + effectiveBuffer;
          pos.hardSlPrice = Math.max(pos.avgEntryPrice * 1.008, Math.min(structSl, pos.avgEntryPrice * (1 + Math.max(1.5, fallbackSl) / 100)));
        } else {
          const structSl = whaleEntry - effectiveBuffer;
          pos.hardSlPrice = Math.min(pos.avgEntryPrice * 0.992, Math.max(structSl, pos.avgEntryPrice * (1 - Math.max(1.5, fallbackSl) / 100)));
        }
      } else if (atrDynamic) {
        const atrDist = atrVal * atrSlMult;
        pos.hardSlPrice = pos.side === 'SHORT' ? pos.avgEntryPrice + atrDist : pos.avgEntryPrice - atrDist;
      } else {
        pos.hardSlPrice = pos.side === 'LONG'
          ? pos.avgEntryPrice * (1 - fallbackSl / 100)
          : pos.avgEntryPrice * (1 + fallbackSl / 100);
      }
    } else if (pos.strategyType === 'WICK_SNIPER_ANTI_MARTINGALE') {
      // Anti-Martingale Pyramiding LONG: Hard SL selalu dihitung ulang ke BAWAH dari Avg Entry baru
      const exitCfg = this.config.exit;
      const slMult = pos.paramsSnapshot?.isLowVolumeAdjusted ? (pos.paramsSnapshot.lowVolumeSlMultiplier || pos.paramsSnapshot.lowVolumeSlTpMultiplier || 2.0) : 1.0;
      const effSlPct = exitCfg.hardStopLossPct * slMult;
      pos.hardSlPrice = parseFloat(binanceFutures.formatPrice(pos.symbol, pos.avgEntryPrice * (1 - effSlPct / 100)));
      pos.slDescription = `Anti-Martingale Hard SL (-${effSlPct.toFixed(2)}% dari Avg Entry $${formatCryptoPrice(pos.avgEntryPrice)})`;
      return;
    } else {
      // Wick Sniper & Exhaustion Sniper
      const exitCfg = this.config.exit;
      const totalLayers = pos.layers?.length || 1;
      const isMultiLayerGrid = totalLayers > 1;
      const isLong = pos.side === 'LONG';
      const normalSlPrice = isLong
        ? pos.avgEntryPrice * (1 - exitCfg.hardStopLossPct / 100)
        : pos.avgEntryPrice * (1 + exitCfg.hardStopLossPct / 100);

      if (isMultiLayerGrid && pos.layers && pos.layers.length > 0) {
        const lastLayer = pos.layers[pos.layers.length - 1];
        const emergencyBuffer = exitCfg.gridEmergencySlBufferPct ?? 2.5;
        const gridEmergencySl = isLong
          ? parseFloat(binanceFutures.formatPrice(pos.symbol, lastLayer.price * (1 - emergencyBuffer / 100)))
          : parseFloat(binanceFutures.formatPrice(pos.symbol, lastLayer.price * (1 + emergencyBuffer / 100)));

        const filledLayers = pos.layers.filter((l) => l.status === 'FILLED').length;
        const requiredLayers = exitCfg.atrMinLayersToProtect && exitCfg.atrMinLayersToProtect > 0
          ? Math.min(exitCfg.atrMinLayersToProtect, totalLayers)
          : totalLayers;
        const shouldDefer = exitCfg.atrDeferHardStopBeforeLastLayer !== false && filledLayers < requiredLayers;

        if (shouldDefer) {
          // Selama jaring belum habis / belum mencapai target proteksi minimum,
          // posisikan Hard SL di luar layer terakhir agar layer di atasnya tidak terpotong prematur
          pos.hardSlPrice = gridEmergencySl;
          pos.slDescription = `Grid Emergency SL (${isLong ? '-' : '+'}${emergencyBuffer}% di luar Layer Terakhir #${totalLayers - 1} @ $${lastLayer.price})`;
          return;
        } else {
          // Ketika seluruh layer terisi penuh (modal 100% terserap),
          // gunakan SL terluar antara persentase normal SL dari rata-rata vs emergency SL
          pos.hardSlPrice = isLong
            ? Math.min(normalSlPrice, gridEmergencySl)
            : Math.max(normalSlPrice, gridEmergencySl);
          pos.slDescription = `Hard SL (${exitCfg.hardStopLossPct}% dari Avg Entry $${formatCryptoPrice(pos.avgEntryPrice)})`;
          return;
        }
      }

      pos.hardSlPrice = normalSlPrice;
      pos.slDescription = `Hard SL (${exitCfg.hardStopLossPct}%)`;
    }
  }

  /**
   * Eksekusi Stage 1 Partial TP (Dual TP / TP1 & TP2)
   * Menutup sebagian kuantitas posisi (default 50%), mengunci cuan,
   * memindahkan Hard SL ke Auto-BEP (Risk-Free), dan menyiapkan target TP2 / Trailing Runner
   */
  private async executeStage1PartialTp(pos: ActivePosition, currentPrice: number): Promise<boolean> {
    if (pos.partialTpDone || pos.totalQty <= 0) return false;
    if (this.partialTpInFlight.has(pos.symbol) || this.closingSymbols.has(pos.symbol)) return false;
    this.partialTpInFlight.add(pos.symbol);

    try {
    const isLong = pos.side === 'LONG';
    const isSmPos = pos.strategyType === 'SMART_MONEY';
    const exitCfg = this.config.exit;
    const ratio = exitCfg.partialTpRatio || 0.5;

    const desiredPartialQty = pos.totalQty * ratio;
    let safePartialQty = parseFloat(binanceFutures.formatQty(pos.symbol, desiredPartialQty));
    let remainingQty = parseFloat(binanceFutures.formatQty(pos.symbol, Math.max(0, pos.totalQty - safePartialQty)));

    const prec = binanceFutures.getPrecision(pos.symbol);
    const minNotional = prec.minNotional || 5.0;
    let notional = safePartialQty * currentPrice;
    let remainingNotional = remainingQty * currentPrice;

    // Jika total posisi cukup untuk dibagi 2 (>= 2.05x minNotional) namun sisa < minNotional, sesuaikan porsi partial
    if ((notional < minNotional * 0.95 || remainingNotional < minNotional * 0.95) && (pos.totalQty * currentPrice) >= minNotional * 2.05) {
      const minSliceQty = (minNotional * 1.02) / currentPrice;
      const adjustedPartial = Math.min(pos.totalQty - minSliceQty, Math.max(minSliceQty, desiredPartialQty));
      safePartialQty = parseFloat(binanceFutures.formatQty(pos.symbol, adjustedPartial));
      remainingQty = parseFloat(binanceFutures.formatQty(pos.symbol, Math.max(0, pos.totalQty - safePartialQty)));
      notional = safePartialQty * currentPrice;
      remainingNotional = remainingQty * currentPrice;
    }

    // Guard Lot Size & Min Notional: Jangan pecah posisi jika sisa atau kuantitas tutup di bawah batas minimum Binance
    if (safePartialQty <= 0 || remainingQty <= 0 || notional < (minNotional * 0.95) || remainingNotional < (minNotional * 0.95)) {
      return false;
    }

    if (this.config.tradingMode === 'LIVE') {
      const closeSide = isLong ? 'SELL' : 'BUY';
      try {
        await binanceFutures.closePositionMarket(pos.symbol, closeSide, safePartialQty);
      } catch (err: any) {
        logger.log('ERROR', `❌ [LIVE PARTIAL TP ERROR] ${pos.symbol}: Gagal eksekusi partial close di Binance: ${err?.message || err}`, pos.symbol);
        return false;
      }
    }

    const partialPnl = Math.round(
      (isLong ? (currentPrice - pos.avgEntryPrice) : (pos.avgEntryPrice - currentPrice)) * safePartialQty * 100
    ) / 100;

    if (this.config.tradingMode !== 'LIVE') {
      this.virtualBalance += partialPnl;
    }

    pos.totalQty = remainingQty;
    pos.totalMarginUsed = (pos.totalQty * pos.avgEntryPrice) / pos.leverage;
    pos.partialTpDone = true;
    pos.partialRealizedPnl = (pos.partialRealizedPnl || 0) + partialPnl;
    pos.partialExitPrice = currentPrice;

    if (pos.layers) {
      for (const l of pos.layers) {
        if (l.status === 'PENDING') {
          l.status = 'CANCELLED';
          if (l.orderId && this.config.tradingMode === 'LIVE') {
            binanceFutures.cancelOrder(pos.symbol, l.orderId).catch(() => {});
          }
        }
      }
    }

    const effectiveBufferPct = isSmPos
      ? (this.config.smartMoney?.autoBepBufferPct ?? 0.25)
      : (exitCfg.bepBufferPct ?? 0.08);

    pos.hardSlPrice = parseFloat(
      binanceFutures.formatPrice(
        pos.symbol,
        isLong
          ? pos.avgEntryPrice * (1 + effectiveBufferPct / 100)
          : pos.avgEntryPrice * (1 - effectiveBufferPct / 100)
      )
    );
    pos.isAutoBepDone = true;
    pos.breakEvenPrice = pos.hardSlPrice;
    pos.slDescription = `Auto-BEP Impas Pasca-TP1 (+${effectiveBufferPct}% @ $${formatCryptoPrice(pos.hardSlPrice)})`;

    const tp2Pct = (exitCfg.takeProfit2Pct && exitCfg.takeProfit2Pct > 0)
      ? exitCfg.takeProfit2Pct
      : (isSmPos ? ((this.config.smartMoney?.takeProfitPct || 1.4) * 1.8) : exitCfg.takeProfitPct * 2);

    pos.targetTp2Price = parseFloat(
      binanceFutures.formatPrice(
        pos.symbol,
        isLong
          ? pos.avgEntryPrice * (1 + tp2Pct / 100)
          : pos.avgEntryPrice * (1 - tp2Pct / 100)
      )
    );
    pos.targetTpPrice = pos.targetTp2Price;

    const trailingAllowed = isSmPos
      ? (this.config.smartMoney?.trailingTpEnabled !== false)
      : exitCfg.trailingTpEnabled;

    if (trailingAllowed) {
      pos.trailingTpActive = true;
      pos.trailingRunnerPrice = currentPrice;
    }

    const tp1PctStr = Math.round(ratio * 100);
    const tp2PctStr = 100 - tp1PctStr;

    logger.log(
      'SUCCESS',
      `🎯 [STAGE 1 PARTIAL TP ${tp1PctStr}%] ${pos.symbol} ${pos.side}: Cuan +$${partialPnl.toFixed(2)} diamankan! Hard SL digeser ke Auto BEP: $${formatCryptoPrice(pos.hardSlPrice)} (+${effectiveBufferPct}%). Sisa ${pos.totalQty} koin (${tp2PctStr}%) ${trailingAllowed ? 'memburu Trailing Runner' : `memburu Stage 2 TP @ $${formatCryptoPrice(pos.targetTpPrice)}`}.`,
      pos.symbol
    );

    telegram.notifyPartialTp(
      pos.symbol,
      partialPnl,
      pos.totalQty,
      pos.hardSlPrice,
      pos.targetTpPrice
    );

    this.broadcastStatus();
    this.persistState();
    return true;
    } finally {
      this.partialTpInFlight.delete(pos.symbol);
    }
  }

  /**
   * Menghitung Win Rate dari trade terakhir (default 20 trade) untuk Anti-Martingale Hysteresis
   */
  public getAntiMartingale20TradeWinRate(windowSize: number = 20): { winRate: number; totalSample: number; wins: number } {
    const isPaper = this.config.tradingMode === 'PAPER';
    const amTrades = this.closedTrades.filter(
      (t) => (t.paramsSnapshot?.strategy === 'WICK_SNIPER_ANTI_MARTINGALE' || (t as any).strategy === 'WICK_SNIPER_ANTI_MARTINGALE') &&
             (t.isPaper === isPaper)
    );

    let sampleTrades = amTrades.slice(0, windowSize);
    if (sampleTrades.length < windowSize) {
      const otherTrades = this.closedTrades.filter(
        (t) => t.isPaper === isPaper && !sampleTrades.some((st) => st.id === t.id)
      );
      sampleTrades = [...sampleTrades, ...otherTrades].slice(0, windowSize);
    }

    if (sampleTrades.length === 0) {
      return { winRate: 60, totalSample: 0, wins: 0 };
    }

    const wins = sampleTrades.filter((t) => t.realizedPnl > 0).length;
    const winRate = Math.round((wins / sampleTrades.length) * 1000) / 10;
    return { winRate, totalSample: sampleTrades.length, wins };
  }

  /**
   * Evaluasi status Auto-Ladder Anti-Martingale dengan Hysteresis Loop 8% (WR < 52% Aktif, WR > 60% Nonaktif)
   */
  public updateAntiMartingaleLadderState(): boolean {
    if (!this.config.exit?.antiMartingaleAutoLadderEnabled) {
      this.antiMartingaleLadderState = false;
      return false;
    }

    const { winRate, totalSample } = this.getAntiMartingale20TradeWinRate(20);
    const lowThreshold = this.config.exit?.antiMartingaleLadderWrLow ?? 52;
    const highThreshold = this.config.exit?.antiMartingaleLadderWrHigh ?? 60;

    if (winRate < lowThreshold) {
      if (!this.antiMartingaleLadderState) {
        this.antiMartingaleLadderState = true;
        logger.log(
          'WARN',
          `🪜 [AUTO-LADDER ANTI-MARTINGALE AKTIF] WR 20 trade (${winRate.toFixed(1)}% [${totalSample} trade]) < ${lowThreshold}%. Mengaktifkan Exit Ladder untuk de-risking defensif & kunci BEP!`
        );
      }
    } else if (winRate > highThreshold) {
      if (this.antiMartingaleLadderState) {
        this.antiMartingaleLadderState = false;
        logger.log(
          'SUCCESS',
          `🎯 [AUTO-LADDER ANTI-MARTINGALE NONAKTIF] WR 20 trade (${winRate.toFixed(1)}% [${totalSample} trade]) > ${highThreshold}%. Menonaktifkan Exit Ladder kembali ke Flat TP tunggal untuk profit maksimal!`
        );
      }
    }
    // Jika lowThreshold <= winRate <= highThreshold:
    // Pertahankan status sebelumnya (Hysteresis buffer 8%)

    return this.antiMartingaleLadderState;
  }

  /**
   * Menghitung ambang batas lonjakan spike dinamis untuk Anti-Martingale (WIB / Asia/Jakarta UTC+7)
   * - Weekend (Sabtu 00:00 s/d Minggu 23:59 WIB): default 2.5%
   * - Weekday (Senin 00:00 s/d Jumat 23:59 WIB): default 2.3%
   */
  public getAntiMartingaleSpikeThreshold(ts: number = Date.now()): {
    threshold: number;
    isWeekend: boolean;
    periodName: 'Weekend' | 'Weekday';
    isDynamic: boolean;
    wibDayName: string;
  } {
    const scannerCfg = this.config.scanner;
    const isDynamic = scannerCfg.dynamicWeekendSpikeEnabled !== false;
    if (!isDynamic) {
      return {
        threshold: scannerCfg.spikeMinPercent ?? 2.0,
        isWeekend: false,
        periodName: 'Weekday',
        isDynamic: false,
        wibDayName: '',
      };
    }
    const wibDate = new Date(ts + 7 * 3600 * 1000);
    const day = wibDate.getUTCDay(); // 0 = Minggu, 6 = Sabtu
    const isWeekend = day === 0 || day === 6;
    const days = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
    const threshold = isWeekend
      ? (scannerCfg.weekendSpikeMinPercent ?? 2.5)
      : (scannerCfg.weekdaySpikeMinPercent ?? 2.3);
    return {
      threshold,
      isWeekend,
      periodName: isWeekend ? 'Weekend' : 'Weekday',
      isDynamic: true,
      wibDayName: days[day] || '',
    };
  }

  public isAntiMartingaleLadderActive(): boolean {
    if (!this.config.exit?.antiMartingaleAutoLadderEnabled) return false;
    return this.antiMartingaleLadderState;
  }

  /**
   * Menghitung persentase tangga Exit Ladder Anti-Martingale secara proporsional & monotonik.
   * Tangga 1 (TP1 + BEP) ditempatkan di 45% dari Flat TP (misal 1.35% saat TP 3%),
   * dan otomatis menjaga jarak minimal +0.15% di atas Layer 1 (layerSpacingPct) agar Layer 1 tidak pernah terblokir
   * meskipun parameter layerSpacingPct atau takeProfitPct diubah.
   */
  private getAntiMartingaleLadderTargets(totalSteps: number, tpMult: number = 1.0): { tp1Pct: number; tp2Pct: number; tp3Pct: number } {
    const exitCfg = this.config.exit;
    const gridCfg = this.config.grid;
    const baseTpPct = (exitCfg?.takeProfitPct ?? 3.0) * tpMult;
    const customTp1 = exitCfg?.antiMartingaleLadderTp1Pct;
    const layer1DistPct = gridCfg?.layerSpacingPct ?? 1.2;
    const autoBaseTp1 = Math.max(0.8, Math.round(baseTpPct * 0.45 * 100) / 100);
    const minAboveLayer1 = (gridCfg?.totalLayers > 1 && baseTpPct > layer1DistPct + 0.15)
      ? Math.min(baseTpPct * 0.85, layer1DistPct + 0.15)
      : 0;
    const tp1Pct = customTp1 && customTp1 > 0
      ? Math.round(customTp1 * tpMult * 100) / 100
      : Math.max(autoBaseTp1, Math.round(minAboveLayer1 * 100) / 100);
    const tp2Pct = totalSteps === 2
      ? Math.max(tp1Pct * 1.8, baseTpPct)
      : Math.max(tp1Pct * 1.7, Math.round(baseTpPct * 0.9 * 100) / 100);
    const configuredTp3 = exitCfg?.takeProfit3Pct && exitCfg.takeProfit3Pct > 0 ? exitCfg.takeProfit3Pct * tpMult : 0;
    const tp3Pct = Math.max(tp2Pct * 1.35, baseTpPct * 1.5, configuredTp3);
    return { tp1Pct, tp2Pct, tp3Pct };
  }

  /**
   * Menghitung target harga per tangga untuk Exit Ladder (mendukung Model Emas 3-Tier & 4-Tier)
   */
  public getLadderTargetPrice(pos: ActivePosition, step: number, totalSteps: number): number {
    const isLong = pos.side === 'LONG';
    const isSm = pos.strategyType === 'SMART_MONEY';
    const isAntiMartingale = pos.strategyType === 'WICK_SNIPER_ANTI_MARTINGALE';
    const exitCfg = this.config.exit;
    const smCfg = this.config.smartMoney || this.getDefaultSmartMoneyConfig();

    if (isSm) {
      const baseTpPct = smCfg.takeProfitPct || 1.4;
      const stepMult = totalSteps === 1 ? 1.0 : (0.5 + ((step - 1) / (totalSteps - 1)) * 1.0);
      const targetPct = baseTpPct * stepMult;
      return parseFloat(
        binanceFutures.formatPrice(
          pos.symbol,
          isLong ? pos.avgEntryPrice * (1 + targetPct / 100) : pos.avgEntryPrice * (1 - targetPct / 100)
        )
      );
    }

    if (isAntiMartingale) {
      const tpMult = pos.paramsSnapshot?.isLowVolumeAdjusted ? (pos.paramsSnapshot.lowVolumeTpMultiplier || 1.0) : 1.0;
      const { tp1Pct, tp2Pct, tp3Pct } = this.getAntiMartingaleLadderTargets(totalSteps, tpMult);

      let targetPct: number;
      if (totalSteps === 2) {
        // Model 2 Tangga: Tangga 1 (de-risking 50% + kunci BEP) -> Tangga 2 (Full Cuan 50%)
        targetPct = step === 1 ? tp1Pct : tp2Pct;
      } else if (totalSteps === 3) {
        if (step === 1) targetPct = tp1Pct;
        else if (step === 2) targetPct = tp2Pct;
        else targetPct = tp3Pct;
      } else {
        targetPct = totalSteps === 1 ? tp1Pct : (tp1Pct + ((step - 1) / (totalSteps - 1)) * (tp3Pct - tp1Pct));
      }

      return parseFloat(
        binanceFutures.formatPrice(
          pos.symbol,
          pos.avgEntryPrice * (1 + targetPct / 100)
        )
      );
    }

    // WICK SNIPER ASYMMETRIC LADDER (Model Emas 3-Tier & 4-Tier)
    const tp1Pct = exitCfg?.takeProfitPct ?? 1.3;
    const tp2Pct = exitCfg?.takeProfit2Pct ?? 2.4;
    const tp3Pct = exitCfg?.takeProfit3Pct ?? 4.5;

    let targetPct: number;
    if (totalSteps === 3) {
      // 3 Tangga Emas: TP1 (1.3%) -> TP2 (2.4%) -> TP3 (4.5% / Runner)
      if (step === 1) targetPct = tp1Pct;
      else if (step === 2) targetPct = tp2Pct;
      else targetPct = tp3Pct;
    } else if (totalSteps === 4) {
      // 4 Tangga: TP1 (1.2%) -> TP2 (2.0%) -> TP3 (3.1%) -> TP4 (4.5% / Runner)
      if (step === 1) targetPct = tp1Pct * 0.92;
      else if (step === 2) targetPct = tp1Pct + (tp2Pct - tp1Pct) * 0.6;
      else if (step === 3) targetPct = tp2Pct * 1.3;
      else targetPct = tp3Pct;
    } else {
      const stepMult = totalSteps === 1 ? 1.0 : (0.7 + ((step - 1) / (totalSteps - 1)) * 1.3);
      targetPct = tp1Pct * stepMult;
    }

    return parseFloat(
      binanceFutures.formatPrice(
        pos.symbol,
        isLong ? pos.avgEntryPrice * (1 + targetPct / 100) : pos.avgEntryPrice * (1 - targetPct / 100)
      )
    );
  }

  /**
   * Eksekusi Ladder Unwinding (Cicil Keluar Bertahap) untuk Smart Money Micro-Grid DCA
   * Membagi volume posisi menjadi N tangga (default 4 tangga @ 25%), merealisasikan cuan bertahap,
   * mengunci BEP risk-free pada tangga pertama, dan membatalkan sisa pending layer DCA.
   */
  private async executeLadderStep(
    pos: ActivePosition,
    currentPrice: number,
    stepIndex: number,
    totalSteps: number
  ): Promise<boolean> {
    if (pos.totalQty <= 0) return false;
    if (this.ladderStepInFlight.has(pos.symbol) || this.closingSymbols.has(pos.symbol)) return false;
    this.ladderStepInFlight.add(pos.symbol);

    try {

    const isLong = pos.side === 'LONG';
    const smCfg = this.config.smartMoney || this.getDefaultSmartMoneyConfig();

    // Catat kuantitas awal ladder saat langkah pertama
    if (!pos.ladderInitialQty || pos.ladderInitialQty <= 0) {
      pos.ladderInitialQty = pos.totalQty;
    }

    const prec = binanceFutures.getPrecision(pos.symbol);
    const minNotional = prec.minNotional || 5.0;
    const currentNotional = pos.totalQty * currentPrice;

    // Jika ini langkah terakhir ATAU sisa posisi tidak cukup untuk dipecah lagi (< 1.9x minNotional):
    // Tutup seluruh sisa posisi (100%)
    const isFinalStep = stepIndex >= totalSteps || currentNotional < (minNotional * 1.9);

    let sliceQty: number;
    let remainingQty: number;

    if (isFinalStep) {
      sliceQty = pos.totalQty;
      remainingQty = 0;
    } else {
      const isSm = pos.strategyType === 'SMART_MONEY';
      let idealSlice: number;
      if (!isSm && totalSteps === 3) {
        // Model Emas 3-Tier: Tangga 1 = 50%, Tangga 2 = 30%, Tangga 3 = 20% (sisa 100%)
        const ratio = stepIndex === 1 ? 0.50 : 0.30;
        idealSlice = pos.ladderInitialQty * ratio;
      } else if (!isSm && totalSteps === 4) {
        // Model 4-Tier: Tangga 1 = 40%, Tangga 2 = 25%, Tangga 3 = 20%, Tangga 4 = 15% (sisa 100%)
        const ratio = stepIndex === 1 ? 0.40 : stepIndex === 2 ? 0.25 : 0.20;
        idealSlice = pos.ladderInitialQty * ratio;
      } else {
        idealSlice = pos.ladderInitialQty / totalSteps;
      }
      const formattedSlice = parseFloat(binanceFutures.formatQty(pos.symbol, idealSlice));
      sliceQty = Math.min(pos.totalQty, formattedSlice);
      remainingQty = parseFloat(binanceFutures.formatQty(pos.symbol, Math.max(0, pos.totalQty - sliceQty)));

      const sliceNotional = sliceQty * currentPrice;
      const remNotional = remainingQty * currentPrice;

      // Jika slice atau remainder di bawah minNotional:
      if (sliceNotional < (minNotional * 0.95) || remNotional < (minNotional * 0.95)) {
        // Fallback: Jika langkah 1 dan total notional < 2x minNotional, langsung tutup 100%
        sliceQty = pos.totalQty;
        remainingQty = 0;
      }
    }

    if (sliceQty <= 0) return false;

    // Eksekusi order market close di Binance jika mode LIVE
    if (this.config.tradingMode === 'LIVE') {
      const closeSide = isLong ? 'SELL' : 'BUY';
      try {
        await binanceFutures.closePositionMarket(pos.symbol, closeSide, sliceQty);
      } catch (err: any) {
        logger.log(
          'ERROR',
          `❌ [LADDER TP ERROR] ${pos.symbol}: Gagal eksekusi ladder close tangga ${stepIndex}/${totalSteps}: ${err?.message || err}`,
          pos.symbol
        );
        return false;
      }
    }

    const partialPnl = Math.round(
      (isLong ? (currentPrice - pos.avgEntryPrice) : (pos.avgEntryPrice - currentPrice)) * sliceQty * 100
    ) / 100;

    if (this.config.tradingMode !== 'LIVE') {
      this.virtualBalance += partialPnl;
    }

    pos.totalQty = remainingQty;
    pos.totalMarginUsed = (pos.totalQty * pos.avgEntryPrice) / pos.leverage;
    pos.ladderStepIndex = stepIndex;
    pos.lastLadderStepAt = Date.now();
    pos.partialRealizedPnl = (pos.partialRealizedPnl || 0) + partialPnl;
    pos.partialExitPrice = currentPrice;
    pos.partialTpDone = true;

    // Pada tangga pertama: Batalkan sisa pending layer DCA dan geser SL ke Auto-BEP (Risk Free)
    if (stepIndex === 1) {
      if (pos.layers) {
        for (const l of pos.layers) {
          if (l.status === 'PENDING') {
            l.status = 'CANCELLED';
            if (l.orderId && this.config.tradingMode === 'LIVE') {
              binanceFutures.cancelOrder(pos.symbol, l.orderId).catch(() => {});
            }
          }
        }
      }

      const isSm = pos.strategyType === 'SMART_MONEY';
      const effectiveBufferPct = isSm
        ? (smCfg.autoBepBufferPct ?? 0.25)
        : (this.config.exit?.bepBufferPct ?? 0.2);
      pos.hardSlPrice = parseFloat(
        binanceFutures.formatPrice(
          pos.symbol,
          isLong
            ? pos.avgEntryPrice * (1 + effectiveBufferPct / 100)
            : pos.avgEntryPrice * (1 - effectiveBufferPct / 100)
        )
      );
      pos.isAutoBepDone = true;
      pos.breakEvenPrice = pos.hardSlPrice;
      pos.slDescription = `Ladder BEP Impas Pasca-TP1 (+${effectiveBufferPct}% @ ${formatCryptoPrice(pos.hardSlPrice)})`;
    }

    const pctRealized = Math.round((sliceQty / (pos.ladderInitialQty || sliceQty)) * 100);

    logger.log(
      'SUCCESS',
      `🎯 [LADDER UNWIND TANGGA ${stepIndex}/${totalSteps}] ${pos.symbol} ${pos.side}: Cicil keluar ${pctRealized}% (${sliceQty} koin) @ ${formatCryptoPrice(currentPrice)} ➜ Cuan +${partialPnl.toFixed(2)} USDT diamankan! (Sisa: ${pos.totalQty} koin, SL BEP: ${formatCryptoPrice(pos.hardSlPrice)})`,
      pos.symbol
    );

    telegram.notifyPartialTp(
      pos.symbol,
      partialPnl,
      pos.totalQty,
      pos.hardSlPrice,
      pos.targetTpPrice
    );

    // Jika posisi sudah habis atau ini langkah terakhir:
    if (remainingQty <= 0) {
      await this.closePosition(pos, 'LADDER_TP', currentPrice);
    } else {
      this.broadcastStatus();
      this.persistState();
    }

    return true;
    } finally {
      this.ladderStepInFlight.delete(pos.symbol);
    }
  }

  /**
   * Menangani pengisian order Limit TP1 di Binance pada mode LIVE
   * Membatalkan seluruh jaring pending, menggeser SL ke BEP riil, dan memasang Limit TP2
   */
  private async handleLivePartialTpHit(
    pos: ActivePosition,
    livePos?: any,
    orderFill?: { filledQty?: number; fillPrice?: number; realizedProfit?: number }
  ) {
    if (pos.partialTpDone) return;

    let remainingQty = livePos ? Math.abs(livePos.positionAmt) : 0;
    let closedQty = 0;

    if (orderFill && orderFill.filledQty && orderFill.filledQty > 0) {
      closedQty = parseFloat(binanceFutures.formatQty(pos.symbol, orderFill.filledQty));
      remainingQty = parseFloat(binanceFutures.formatQty(pos.symbol, Math.max(0, pos.totalQty - closedQty)));
    } else if (livePos && Math.abs(livePos.positionAmt) < pos.totalQty) {
      remainingQty = Math.abs(livePos.positionAmt);
      closedQty = parseFloat(binanceFutures.formatQty(pos.symbol, pos.totalQty - remainingQty));
    } else {
      const ratio = this.config.exit.partialTpRatio || 0.7;
      closedQty = parseFloat(binanceFutures.formatQty(pos.symbol, pos.totalQty * ratio));
      remainingQty = parseFloat(binanceFutures.formatQty(pos.symbol, Math.max(0, pos.totalQty - closedQty)));
    }

    if (remainingQty <= 0) {
      // Jika seluruh sisa posisi di Binance sudah 0, finalize trade dengan Take Profit
      await this.closePosition(pos, 'TAKE_PROFIT', pos.targetTp2Price || pos.targetTpPrice);
      return;
    }

    if (closedQty <= 0) return;

    const isLong = pos.side === 'LONG';
    pos.partialTpDone = true;
    const fillPx = orderFill?.fillPrice || pos.targetTpPrice || pos.avgEntryPrice;
    const partialPnl = (orderFill?.realizedProfit && orderFill.realizedProfit > 0)
      ? Math.round(orderFill.realizedProfit * 100) / 100
      : Math.round((isLong ? (fillPx - pos.avgEntryPrice) : (pos.avgEntryPrice - fillPx)) * closedQty * 100) / 100;
    pos.totalQty = parseFloat(binanceFutures.formatQty(pos.symbol, remainingQty));
    pos.partialRealizedPnl = (pos.partialRealizedPnl || 0) + partialPnl;
    pos.partialExitPrice = orderFill?.fillPrice || pos.targetTpPrice;

    this.auditTradeLifecycle(pos.symbol, 'PARTIAL_CLOSE_CONFIRMED', {
      side: isLong ? 'SELL' : 'BUY',
      qty: closedQty,
      realizedPnl: partialPnl,
      remainingQty: pos.totalQty,
      status: 'CLOSED_PARTIAL',
    });

    // 1. Batalkan seluruh jaring pending grid di Binance
    await binanceFutures.cancelAllOrders(pos.symbol).catch(() => { });
    pos.lastTpOrderId = pos.tpOrderId || pos.tp2OrderId || pos.lastTpOrderId;
    pos.tpOrderId = undefined;
    pos.tp2OrderId = undefined;
    if (pos.layers) {
      for (const l of pos.layers) {
        if (l.status === 'PENDING') {
          l.status = 'CANCELLED';
        }
      }
    }

    // 2. Geser Hard Stop Loss ke titik BEP RIIL BINANCE (sudah include seluruh biaya fee transaksi + parameter buffer!)
    const effectiveBufferPct = this.config.exit.bepBufferPct ?? 0.08;
    const safeBufferPrice = isLong
      ? pos.avgEntryPrice * (1 + effectiveBufferPct / 100)
      : pos.avgEntryPrice * (1 - effectiveBufferPct / 100);
    let bepPrice = safeBufferPrice;
    const bepValid = (b?: number) => !!b && b > 0 && (isLong ? b > pos.avgEntryPrice : b < pos.avgEntryPrice);
    if (bepValid(livePos?.breakEvenPrice)) {
      bepPrice = isLong ? Math.max(safeBufferPrice, livePos.breakEvenPrice) : Math.min(safeBufferPrice, livePos.breakEvenPrice);
    } else {
      try {
        const p = await binanceFutures.getOpenPosition(pos.symbol, pos.side);
        if (p && bepValid(p.breakEvenPrice)) {
          bepPrice = isLong ? Math.max(safeBufferPrice, p.breakEvenPrice!) : Math.min(safeBufferPrice, p.breakEvenPrice!);
        }
      } catch { }
    }
    pos.hardSlPrice = bepPrice;
    pos.breakEvenPrice = bepPrice;

    // 3. Target TP tahap 2 digeser sesuai takeProfit2Pct
    const tp2Pct = this.config.exit.takeProfit2Pct && this.config.exit.takeProfit2Pct > 0
      ? this.config.exit.takeProfit2Pct
      : this.config.exit.takeProfitPct * 2;
    pos.targetTp2Price = isLong
      ? pos.avgEntryPrice * (1 + tp2Pct / 100)
      : pos.avgEntryPrice * (1 - tp2Pct / 100);
    pos.targetTpPrice = pos.targetTp2Price;

    const tp1PctStr = Math.round((this.config.exit.partialTpRatio || 0.7) * 100);
    const tp2PctStr = 100 - tp1PctStr;

    // 4. Pasang order Limit BUY TP2 baru atau aktifkan Trailing Runner
    if (pos.totalQty > 0) {
      if (this.config.exit.trailingTpEnabled) {
        pos.trailingTpActive = true;
        pos.trailingRunnerPrice = orderFill?.fillPrice || pos.currentPrice || pos.targetTpPrice;
        logger.log(
          'SUCCESS',
          `🚀 [TRAILING RUNNER DIAKTIFKAN] ${pos.symbol}: TP1 berhasil diamankan. Sisa ${pos.totalQty} koin (${tp2PctStr}%) kini memburu profit trailing lebih dalam dengan proteksi Auto BEP!`,
          pos.symbol
        );
      } else {
        await this.syncLiveTakeProfitOrder(pos);
      }
    }

    logger.log(
      'SUCCESS',
      `🎯 [STAGE 1 TP ${tp1PctStr}% TERISI DI BINANCE] ${pos.symbol}: Cuan Maker +$${partialPnl.toFixed(2)} aman! Grid pending dibatalkan, Hard SL digeser ke Auto BEP: $${formatCryptoPrice(pos.hardSlPrice)} (Buffer ${effectiveBufferPct}%). Sisa ${pos.totalQty} koin (${tp2PctStr}%) ${this.config.exit.trailingTpEnabled ? 'memburu Trailing Runner' : `memburu TP2 @ $${formatCryptoPrice(pos.targetTp2Price || 0)}`}.`,
      pos.symbol
    );
    telegram.notifyPartialTp(
      pos.symbol,
      partialPnl,
      pos.totalQty,
      pos.avgEntryPrice,
      pos.targetTp2Price
    );
    this.broadcastStatus();
    this.persistState();
  }

  /**
   * Eksekusi layer pyramiding ke atas secara Market Order (Mode LIVE untuk Anti-Martingale LONG)
   */
  private async executeAntiMartingaleLayerLive(pos: ActivePosition, layer: GridLayer): Promise<void> {
    if (
      this.config.tradingMode !== 'LIVE' ||
      this.pyramidingSymbols.has(pos.symbol) ||
      this.closingSymbols.has(pos.symbol) ||
      !this.activePositions.has(pos.symbol)
    ) {
      return;
    }
    if (pos.status !== 'SNIPING' || layer.status !== 'PENDING') return;
    if (!this.config.exit.trailingTpEnabled && (pos.currentPrice >= pos.targetTpPrice || layer.price >= pos.targetTpPrice)) {
      return;
    }

    this.pyramidingSymbols.add(pos.symbol);
    try {
      const symbol = pos.symbol;
      // Defensive check: pastikan posisi LONG masih benar-benar terbuka di Binance sebelum menembak layer pyramiding
      // (mencegah pembukaan posisi baru jika Limit TP sudah baru saja terisi di Binance sebelum WS notif tiba)
      const preCheck = await binanceFutures.getOpenPosition(symbol, 'LONG').catch(() => undefined);
      if (preCheck !== undefined && (!preCheck || Math.abs(preCheck.positionAmt) <= 0)) {
        logger.log('INFO', `⏭️ [ANTI-MARTINGALE SKIP] ${symbol} posisi di Binance sudah tertutup (kemungkinan Limit TP sudah terisi). Membatalkan Market Buy Layer #${layer.layerIndex}.`, symbol);
        return;
      }

      this.auditTradeLifecycle(symbol, 'GRID_LAYER_PLACED', {
        layerIndex: layer.layerIndex,
        side: 'BUY',
        price: layer.price,
        qty: layer.qty,
        status: 'MARKET_PYRAMID_SENT',
      });

      const res = await binanceFutures.openMarketOrder(symbol, 'BUY', layer.qty);
      if (!res?.orderId) {
        const errMsg = binanceFutures.lastOrderError || 'Cek saldo margin atau limit Binance.';
        layer.status = 'CANCELLED';
        logger.log(
          'WARN',
          `⚠️ [ANTI-MARTINGALE LIVE GAGAL] ${symbol} Layer #${layer.layerIndex} ditolak Binance @ $${formatCryptoPrice(layer.price)}: ${errMsg}`,
          symbol
        );
        telegram.notifyMarginInsufficient(symbol, `Pyramiding Anti-Martingale Layer #${layer.layerIndex}`, {
          reason: errMsg,
          availableBalance: this.liveAvailableBalance > 0 ? this.liveAvailableBalance : undefined,
          requiredAmount: layer.marginUsdt,
        });
        this.persistState();
        return;
      }

      layer.orderId = String(res.orderId);
      layer.status = 'FILLED';
      layer.filledAt = Date.now();
      this.lastPyramidingAt.set(symbol, Date.now());

      let fillQty = parseFloat(res.executedQty || '0');
      let cumQuote = parseFloat(res.cumQuote || '0');
      let fillPrice = parseFloat(res.avgPrice || '0');
      if ((!fillPrice || fillPrice <= 0) && fillQty > 0 && cumQuote > 0) {
        fillPrice = cumQuote / fillQty;
      }
      if (!fillPrice || fillPrice <= 0) {
        await new Promise((r) => setTimeout(r, 250));
        const ord = await binanceFutures.getOrder(symbol, res.orderId).catch(() => null);
        if (ord && parseFloat(ord.avgPrice || '0') > 0) {
          fillPrice = parseFloat(ord.avgPrice);
          fillQty = parseFloat(ord.executedQty || '0') || fillQty;
        }
      }
      if (fillPrice > 0) layer.price = fillPrice;
      if (fillQty > 0) layer.qty = fillQty;
      layer.volumeUsdt = parseFloat((layer.qty * layer.price).toFixed(2));
      layer.marginUsdt = (layer.qty * layer.price) / (pos.leverage || this.config.leverage || 5);

      const realPos = await binanceFutures.getOpenPosition(symbol, 'LONG').catch(() => null);
      if (realPos && Math.abs(realPos.positionAmt) > 0) {
        pos.totalQty = Math.abs(realPos.positionAmt);
        if (realPos.entryPrice > 0) pos.avgEntryPrice = realPos.entryPrice;
        if (realPos.breakEvenPrice && realPos.breakEvenPrice > 0) pos.breakEvenPrice = realPos.breakEvenPrice;
        pos.totalMarginUsed = (pos.totalQty * pos.avgEntryPrice) / (pos.leverage || this.config.leverage || 5);
        const tpCalc = this.calculatePositionTpPrices(pos);
        pos.targetTpPrice = tpCalc.targetTpPrice;
        pos.targetTp2Price = tpCalc.targetTp2Price;
        pos.isBepDefenseActive = false;
        this.recalculatePositionSl(pos);
        if (this.config.exit.atrDynamicSlTpEnabled) {
          await this.applyAtrTargetsToPosition(pos);
        }
        pos.trailingTpActive = false;
        pos.trailingRunnerPrice = undefined;
        pos.peakPnlPct = 0;
        pos.highestPrice = pos.currentPrice || pos.avgEntryPrice;
        pos.lowestPrice = pos.currentPrice || pos.avgEntryPrice;
        await this.syncLiveTakeProfitOrder(pos);
      } else {
        await this.recalculatePositionAverage(pos);
      }
      this.lastPyramidingAt.set(symbol, Date.now());

      this.enrichLayerMarketData(symbol, layer).catch(() => {});
      logger.log(
        'SNIPER',
        `🪜 [ANTI-MARTINGALE LIVE] ${symbol} Layer #${layer.layerIndex} terbeli naik @ $${formatCryptoPrice(layer.price)} (Total Qty: ${pos.totalQty} | Avg: $${formatCryptoPrice(pos.avgEntryPrice)} | New TP: $${formatCryptoPrice(pos.targetTpPrice)} | New SL: $${formatCryptoPrice(pos.hardSlPrice)})`,
        symbol
      );
      telegram.notifyLayerFill(
        pos,
        layer,
        pos.layers.filter((l) => l.status === 'FILLED').length,
        pos.layers.length
      );
      this.persistState();
      this.broadcastStatus();
    } finally {
      this.pyramidingSymbols.delete(pos.symbol);
    }
  }

  /**
   * Smart Grid Queue: Menempatkan layer berikutnya dari antrean jika order limit SELL di Binance < QUEUE_DEPTH
   */
  private async deployNextGridLayerInQueue(pos: ActivePosition) {
    if (this.config.tradingMode !== 'LIVE' || !pos.layers) return;
    if (pos.strategyType === 'WICK_SNIPER_ANTI_MARTINGALE') return;
    if (pos.status === 'CLOSING' || pos.status === 'CLOSED') return;
    if (this.deployingQueueSymbols.has(pos.symbol)) return;

    const isWickGrid = pos.strategyType !== 'SMART_MONEY';
    const layerDelayMs = isWickGrid ? Math.max(0, (this.config.grid?.minLayerFillDelaySeconds ?? 0) * 1000) : 0;
    if (layerDelayMs > 0 && (Date.now() - pos.openedAt) < layerDelayMs) {
      return;
    }

    const effectiveDeployAll = (isWickGrid && layerDelayMs > 0) ? false : !!this.config.grid.deployAllLayersAtOnce;
    const QUEUE_DEPTH = effectiveDeployAll ? 999 : 2;
    // Hitung berapa layer SELL yang saat ini berstatus PENDING dan aktif memiliki orderId di Binance
    const activeBinanceLayers = pos.layers.filter(
      (l) => l.status === 'PENDING' && l.orderId && l.layerIndex > 0
    );

    if (activeBinanceLayers.length >= QUEUE_DEPTH) {
      return; // Sudah cukup 2 layer aktif di Binance
    }

    // Ambil layer PENDING berikutnya yang belum dikirim ke Binance (orderId masih kosong)
    const nextQueuedLayer = pos.layers.find(
      (l) => l.status === 'PENDING' && !l.orderId && l.layerIndex > 0
    );

    if (!nextQueuedLayer) {
      return; // Semua layer sudah terpasang atau terisi
    }

    this.deployingQueueSymbols.add(pos.symbol);
    logger.log(
      'INFO',
      `🚀 [SMART GRID QUEUE] ${pos.symbol}: Memajukan Layer #${nextQueuedLayer.layerIndex} dari antrean ke Binance Limit Order @ $${nextQueuedLayer.price.toFixed(6)} (Qty: ${nextQueuedLayer.qty})`,
      pos.symbol
    );

    const layerSide: 'BUY' | 'SELL' = pos.side === 'LONG' ? 'BUY' : 'SELL';
    try {
      const res = await binanceFutures.placeLimitOrder(
        pos.symbol,
        layerSide,
        nextQueuedLayer.qty,
        nextQueuedLayer.price,
        false,
        pos.side === 'LONG' ? 'LONG' : 'SHORT'
      );

      if (res?.orderId) {
        nextQueuedLayer.orderId = String(res.orderId);
        this.auditTradeLifecycle(pos.symbol, 'GRID_LAYER_PLACED', {
          layerIndex: nextQueuedLayer.layerIndex,
          side: layerSide,
          price: nextQueuedLayer.price,
          qty: nextQueuedLayer.qty,
          orderId: nextQueuedLayer.orderId,
          status: 'ACTIVE_FROM_QUEUE',
        });
        logger.log(
          'SUCCESS',
          `✅ [GRID QUEUE AKTIF] ${pos.symbol}: Layer #${nextQueuedLayer.layerIndex} (${layerSide}) berhasil dipasang di Binance (Order ID: #${nextQueuedLayer.orderId})`,
          pos.symbol
        );
      } else {
        const errMsg = res?.msg || res?.message || JSON.stringify(res);
        logger.log(
          'WARN',
          `⚠️ [GRID QUEUE GAGAL] ${pos.symbol}: Gagal memasang Layer #${nextQueuedLayer.layerIndex}. Alasan: ${errMsg}`,
          pos.symbol
        );
      }
    } catch (e: any) {
      logger.log('ERROR', `❌ [GRID QUEUE ERROR] ${pos.symbol} Layer #${nextQueuedLayer.layerIndex}: ${e.message}`, pos.symbol);
    } finally {
      this.deployingQueueSymbols.delete(pos.symbol);
    }
  }

  /**
   * Menangani event ORDER_TRADE_UPDATE seketika (<50ms) dari Private User Data Stream Binance
   * 1. Menghabisi semua order grid tersisa seketika saat Take Profit terisi (Mencegah bencana TAKEUSDT)
   * 2. Menutup posisi seketika dan mencatat profit riil
   * 3. Memperbarui ukuran Take Profit dan memajukan antrean Smart Grid Queue saat layer limit terisi
   */
  private async handleUserOrderTradeUpdate(order: any) {
    if (!order || !order.s) return;
    const symbol = order.s;
    const pos = this.activePositions.get(symbol);
    if (!pos) return;
    if (pos.status === 'CLOSING' || pos.status === 'CLOSED') return;

    const orderId = String(order.i);
    const side = order.S; // 'BUY' | 'SELL'
    const status = order.X; // 'FILLED' | 'PARTIALLY_FILLED' | 'CANCELED' | 'EXPIRED' | 'NEW'
    const isReduceOnly = Boolean(order.R);
    const fillPrice = parseFloat(order.ap || order.L || '0');
    const filledQty = parseFloat(order.z || order.l || '0');
    const realizedProfit = parseFloat(order.rp || '0');

    // 1. ORDER BUY TERISI: TAKE PROFIT
    const isLong = pos.side === 'LONG';
    const tpSide = isLong ? 'SELL' : 'BUY';
    const gridSide = isLong ? 'BUY' : 'SELL';

    // 1. ORDER TAKE PROFIT TERISI
    if (side === tpSide && (status === 'FILLED' || status === 'PARTIALLY_FILLED')) {
      const isTpMatch = (pos.tpOrderId && String(pos.tpOrderId) === orderId) ||
                        (pos.tp2OrderId && String(pos.tp2OrderId) === orderId) ||
                        isReduceOnly;

      if (isTpMatch) {
        if (status === 'FILLED') {
          // Kasus Partial TP (Tahap 1 selesai)
          if (pos.strategyType !== 'WICK_SNIPER_ANTI_MARTINGALE' && this.config.exit.partialTpEnabled && !pos.partialTpDone && pos.tpOrderId && String(pos.tpOrderId) === orderId) {
            logger.log(
              'SUCCESS',
              `⚡ [USER STREAM] TP1 terisi instan untuk ${symbol} @ $${fillPrice}! Membatalkan antrean jaring & mengaktifkan BEP...`,
              symbol
            );
            await binanceFutures.cancelAllOrders(symbol).catch(() => {});
            const livePos = await binanceFutures.getOpenPosition(symbol).catch(() => null);
            await this.handleLivePartialTpHit(pos, livePos || undefined, { filledQty, fillPrice, realizedProfit });
            return;
          }

          // Full Take Profit Hit!
          const exitReason = pos.isBepDefenseActive ? 'BEP_DEFENSE' : 'TAKE_PROFIT';
          logger.log(
            'SUCCESS',
            pos.isBepDefenseActive
              ? `🛡️ [BEP DEFENSE TERISI INSTAN] ${symbol}: Modal berhasil diselamatkan di BEP @ $${fillPrice}! Realized PnL: +$${realizedProfit.toFixed(4)}. Seketika membatalkan SELURUH antrean order di Binance!`
              : `🎯 [USER STREAM INSTANT TP] ${symbol} Take Profit FILLED @ $${fillPrice}! Realized PnL: +$${realizedProfit.toFixed(4)}. Seketika membatalkan SELURUH antrean order di Binance!`,
            symbol
          );

          // Tandai seluruh layer pending tersisa sebagai CANCELLED
          if (pos.layers) {
            for (const l of pos.layers) {
              if (l.status === 'PENDING') l.status = 'CANCELLED';
            }
          }

          // Tutup trade secara resmi (closePosition langsung mengunci closingSymbols, mengubah status ke CLOSING, dan membatalkan seluruh order di Binance)
          await this.closePosition(pos, exitReason, fillPrice > 0 ? fillPrice : pos.targetTpPrice);
          return;
        }
      }
    }

    // 2. ORDER ENTRY/GRID TERISI
    if (side === gridSide && status === 'FILLED') {
      if (pos.strategyType === 'WICK_SNIPER_ANTI_MARTINGALE' && this.pyramidingSymbols.has(symbol)) {
        return; // Sedang disinkronkan langsung oleh executeAntiMartingaleLayerLive
      }
      let layer = pos.layers.find((l) => l.orderId && String(l.orderId) === orderId);
      if (!layer) {
        layer = pos.layers.find((l) => l.status === 'PENDING' && fillPrice > 0 && Math.abs(l.price - fillPrice) / fillPrice < 0.005);
      }

      if (layer && layer.status === 'PENDING') {
        layer.status = 'FILLED';
        layer.filledAt = Date.now();
        layer.volumeUsdt = layer.volumeUsdt || parseFloat((layer.qty * (fillPrice || layer.price)).toFixed(2));
        this.enrichLayerMarketData(pos.symbol, layer).catch(() => {});
        if (!layer.orderId) layer.orderId = orderId;

        logger.log(
          'SNIPER',
          `🕸️ [USER STREAM LAYER FILLED] ${symbol} Layer #${layer.layerIndex} terisi instan @ $${fillPrice}! Total Qty bertambah...`,
          symbol
        );

        // Ambil posisi riil untuk sinkronisasi akurat volume dan break-even price
        const livePos = await binanceFutures.getOpenPosition(symbol).catch(() => null);
        if (livePos && Math.abs(livePos.positionAmt) > 0) {
          pos.totalQty = Math.abs(livePos.positionAmt);
          if (livePos.entryPrice > 0) {
            pos.avgEntryPrice = livePos.entryPrice;
          }
          if (livePos.breakEvenPrice && livePos.breakEvenPrice > 0) {
            pos.breakEvenPrice = livePos.breakEvenPrice;
          }
          const exitCfg = this.config.exit;
          const tpCalc = this.calculatePositionTpPrices(pos);
          pos.targetTpPrice = tpCalc.targetTpPrice;
          pos.targetTp2Price = tpCalc.targetTp2Price;

          if (tpCalc.isBepActive && !pos.isBepDefenseActive) {
            pos.isBepDefenseActive = true;
            pos.bepDefenseReason = tpCalc.bepReason;
            logger.log(
              'WARN',
              `🛡️ [BEP DEFENSE DIAKTIFKAN] ${pos.symbol}: ${tpCalc.bepReason}. Target TP dipindahkan ke BEP ($${pos.targetTpPrice.toFixed(6)}) demi mengamankan modal dari monster pump!`,
              pos.symbol
            );
          } else if (!tpCalc.isBepActive) {
            pos.isBepDefenseActive = false;
          }

          this.recalculatePositionSl(pos);

      // Sinkronkan trigger Auto-BEP Smart Money dengan harga rata-rata baru
      if (pos.strategyType === 'SMART_MONEY' && !pos.isAutoBepDone && this.config.smartMoney?.autoBepEnabled !== false) {
        const smCfg = this.config.smartMoney;
        const isShort = pos.side === 'SHORT';
        const atrDynamic = smCfg?.atrDynamicSlTpEnabled !== false && (pos.atr || 0) > 0;
        const atrVal = pos.atr || 0;
        const tpMult = pos.paramsSnapshot?.isLowVolumeAdjusted ? (pos.paramsSnapshot.lowVolumeTpMultiplier || 1.0) : 1.0;
        if (atrDynamic) {
          const bepMult = (smCfg?.atrBepTriggerMultiplier ?? 0.6) * tpMult;
          const bepDist = atrVal * bepMult;
          pos.bepTriggerPrice = parseFloat(binanceFutures.formatPrice(
            pos.symbol,
            isShort ? pos.avgEntryPrice - bepDist : pos.avgEntryPrice + bepDist
          ));
        } else {
          const fallbackTpPct = smCfg?.takeProfitPct || 1.5;
          const triggerPct = (fallbackTpPct * 0.4) / 100;
          pos.bepTriggerPrice = parseFloat(binanceFutures.formatPrice(
            pos.symbol,
            isShort ? pos.avgEntryPrice * (1 - triggerPct) : pos.avgEntryPrice * (1 + triggerPct)
          ));
        }
      }
          pos.totalMarginUsed = (pos.totalQty * pos.avgEntryPrice) / pos.leverage;

          this.updateTrailingSL(pos);

          // Reset status trailing runner & acuan ATH/ATL saat layer averaging baru terisi
          pos.trailingTpActive = false;
          pos.trailingRunnerPrice = undefined;
          pos.peakPnlPct = 0;
          pos.highestPrice = pos.currentPrice || pos.avgEntryPrice;
          pos.lowestPrice = pos.currentPrice || pos.avgEntryPrice;

          // Update order Limit TP di Binance dengan volume baru
          await this.syncLiveTakeProfitOrder(pos);

          // Pasang layer berikutnya dari Smart Grid Queue
          await this.deployNextGridLayerInQueue(pos);
        }
      }
    }

    // 3. ORDER SELL DIBATALKAN / EXPIRED
    if (side === gridSide && (status === 'CANCELED' || status === 'EXPIRED')) {
      const layer = pos.layers.find((l) => l.orderId && String(l.orderId) === orderId);
      if (layer && layer.status === 'PENDING') {
        layer.status = 'CANCELLED';
      }
    }
  }

  /**
   * Memasang atau memperbarui Order LIMIT BUY (Take Profit) langsung di buku pesanan Binance
   * Nol slippage & mendapatkan fee Maker (0.02%) yang jauh lebih hemat daripada market order
   */
  public async syncLiveTakeProfitOrder(pos: ActivePosition) {
    if (this.config.tradingMode !== 'LIVE' || !pos.targetTpPrice || pos.totalQty <= 0) return;
    if (pos.status === 'CLOSING' || pos.status === 'CLOSED' || this.closingSymbols.has(pos.symbol)) return;
    if (this.syncingTpSymbols.has(pos.symbol)) return;
    this.syncingTpSymbols.add(pos.symbol);

    try {
      // 1. Batalkan SELURUH order Take Profit lama yang ada di Binance untuk koin ini
      // Ini mencegah duplikasi order ganda dan error "ReduceOnly Order Failed" akibat sisa order di Binance
      const isLong = pos.side === 'LONG';
      const tpClosingSide: 'BUY' | 'SELL' = isLong ? 'SELL' : 'BUY';
      try {
        const openOrders = await binanceFutures.getOpenOrders(pos.symbol);
        const existingTpOrders = openOrders.filter((o: any) => o.side === tpClosingSide);
        for (const bo of existingTpOrders) {
          await binanceFutures.cancelOrder(pos.symbol, bo.orderId).catch(() => {});
        }
      } catch { }

      if ((pos.status as string) === 'CLOSING' || (pos.status as string) === 'CLOSED' || this.closingSymbols.has(pos.symbol)) {
        return;
      }

      pos.tpOrderId = undefined;
      pos.tp2OrderId = undefined;

      // Pastikan target TP valid (untuk SHORT di bawah modal, untuk LONG di atas modal)
      const isTpValid = isLong ? (pos.targetTpPrice > pos.avgEntryPrice) : (pos.targetTpPrice < pos.avgEntryPrice);
      if (!isTpValid) {
        logger.log(
          'WARN',
          `⚠️ [TARGET TP TIDAK VALID] ${pos.symbol}: Target TP ($${pos.targetTpPrice.toFixed(6)}) ${isLong ? '<=' : '>='} Avg Entry ($${pos.avgEntryPrice.toFixed(6)}). Menunda order limit.`,
          pos.symbol
        );
        return;
      }

      const isSm = pos.strategyType === 'SMART_MONEY';
      const isAntiMartingale = pos.strategyType === 'WICK_SNIPER_ANTI_MARTINGALE';
      const smCfg = this.config.smartMoney || this.getDefaultSmartMoneyConfig();
      const isLadderActive = (isSm && (smCfg.ladderExitEnabled ?? ((smCfg.entryLayers || 1) > 1)))
        || (!isSm && !isAntiMartingale && !!this.config.exit?.ladderExitEnabled)
        || (isAntiMartingale && !!this.config.exit?.antiMartingaleAutoLadderEnabled && (this.isAntiMartingaleLadderActive() || !!pos.isLadderActive || (pos.ladderStepIndex || 0) > 0));

      if (isLadderActive) {
        if (pos.tpOrderId) {
          binanceFutures.cancelOrder(pos.symbol, pos.tpOrderId).catch(() => {});
          pos.lastTpOrderId = pos.tpOrderId;
          pos.tpOrderId = undefined;
        }
        const totalSteps = isSm
          ? Math.max(2, Math.min(6, smCfg.ladderSteps || 4))
          : isAntiMartingale
            ? Math.max(2, Math.min(6, pos.totalLadderSteps || this.config.exit?.antiMartingaleLadderSteps || 2))
            : Math.max(2, Math.min(6, this.config.exit?.ladderSteps || 4));
        logger.log(
          'INFO',
          `🪜 [LADDER TP SIAGA] ${pos.symbol}: Mode Cicil Keluar Bertahap aktif (${totalSteps} Tangga @ ${Math.round(100 / totalSteps)}%). Bot mengawal eksekusi secara dinamis.`,
          pos.symbol
        );
        return;
      }

      const exitCfg = this.config.exit;
      const atrMode = !!this.config.exit.atrDynamicSlTpEnabled;
      const closeSide = tpClosingSide;

      // KASUS A: Partial TP Aktif dan Tahap 1 belum selesai -> Pasang DUAL LIMIT ORDER (TP1 50% & TP2 50%)
      if (!isAntiMartingale && exitCfg.partialTpEnabled && !pos.partialTpDone && !pos.isBepDefenseActive) {
        const ratio = exitCfg.partialTpRatio || 0.5;
        const plannedTp1Qty = pos.totalQty * ratio;
        const tp1Qty = parseFloat(binanceFutures.formatQty(pos.symbol, plannedTp1Qty));
        const tp2Qty = parseFloat(binanceFutures.formatQty(pos.symbol, pos.totalQty - tp1Qty));

        const tp1Price = atrMode && pos.targetTpPrice
          ? pos.targetTpPrice
          : (isLong ? pos.avgEntryPrice * (1 + exitCfg.takeProfitPct / 100) : pos.avgEntryPrice * (1 - exitCfg.takeProfitPct / 100));
        const tp2Pct = exitCfg.takeProfit2Pct && exitCfg.takeProfit2Pct > 0
          ? exitCfg.takeProfit2Pct
          : exitCfg.takeProfitPct * 2;
        const tp2Price = atrMode && pos.targetTp2Price
          ? pos.targetTp2Price
          : (isLong ? pos.avgEntryPrice * (1 + tp2Pct / 100) : pos.avgEntryPrice * (1 - tp2Pct / 100));
        pos.targetTpPrice = tp1Price;
        pos.targetTp2Price = tp2Price;

        const prec = binanceFutures.getPrecision(pos.symbol);
        const tp1Notional = tp1Qty * tp1Price;
        const tp2Notional = tp2Qty * tp2Price;
        const canSplit = tp1Qty > 0 && tp2Qty > 0 && tp1Notional >= prec.minNotional && tp2Notional >= prec.minNotional;

        if (canSplit) {
          const tpStartTime = Date.now();
          if (exitCfg.trailingTpEnabled) {
            // BEST PRACTICE HYBRID DUAL TP + TRAILING:
            // Pasang Limit Order Maker HANYA untuk TP1 (50%).
            // Sisa 50% runner TIDAK dipasangi order limit kaku, melainkan disiapkan sebagai TRAILING RUNNER saat TP1 terisi!
            const tp1Res = await binanceFutures.placeLimitOrder(pos.symbol, closeSide, tp1Qty, tp1Price, true);
            const tpLatencyMs = Date.now() - tpStartTime;
            if (tp1Res?.orderId) {
              pos.tpOrderId = String(tp1Res.orderId);
              this.auditTradeLifecycle(pos.symbol, 'TP_LIMIT_PLACED', {
                side: closeSide,
                targetTpPrice: tp1Price,
                qty: tp1Qty,
                orderId: pos.tpOrderId,
                status: 'ACTIVE_STAGE1',
              });
              const tp1RatioStr = Math.round(ratio * 100);
              const tp2RatioStr = 100 - tp1RatioStr;
              logger.log(
                'SUCCESS',
                `🎯 [HYBRID DUAL TP + TRAILING AKTIF] ${pos.symbol} ${pos.side}: TP1 Maker (${tp1RatioStr}%: ${tp1Qty} koin @ $${tp1Price.toFixed(6)}) terpasang di Binance. Sisa ${tp2Qty} koin (${tp2RatioStr}%) disiapkan sebagai TRAILING RUNNER dinamis (${tpLatencyMs}ms).`,
                pos.symbol
              );
              return;
            }
          } else {
            const [tp1Res, tp2Res] = await Promise.all([
              binanceFutures.placeLimitOrder(pos.symbol, closeSide, tp1Qty, tp1Price, true),
              binanceFutures.placeLimitOrder(pos.symbol, closeSide, tp2Qty, tp2Price, true),
            ]);
            const tpLatencyMs = Date.now() - tpStartTime;

            if (tp1Res?.orderId) {
              pos.tpOrderId = String(tp1Res.orderId);
              this.auditTradeLifecycle(pos.symbol, 'TP_LIMIT_PLACED', {
                side: closeSide,
                targetTpPrice: tp1Price,
                qty: tp1Qty,
                orderId: pos.tpOrderId,
                status: 'ACTIVE_STAGE1',
              });
            }
            if (tp2Res?.orderId) {
              pos.tp2OrderId = String(tp2Res.orderId);
              this.auditTradeLifecycle(pos.symbol, 'TP_LIMIT_PLACED', {
                side: closeSide,
                targetTpPrice: tp2Price,
                qty: tp2Qty,
                orderId: pos.tp2OrderId,
                status: 'ACTIVE_STAGE2',
              });
            }

            if (pos.tpOrderId && pos.tp2OrderId) {
              const tp1RatioStr = Math.round(ratio * 100);
              const tp2RatioStr = 100 - tp1RatioStr;
              logger.log(
                'SUCCESS',
                `🎯 [DUAL LIMIT TP AKTIF] ${pos.symbol} ${pos.side}: TP1 (${tp1RatioStr}%: ${tp1Qty} koin @ $${tp1Price.toFixed(6)}) & TP2 (${tp2RatioStr}%: ${tp2Qty} koin @ $${tp2Price.toFixed(6)}) terpasang (${tpLatencyMs}ms | Maker 0.02%)`,
                pos.symbol
              );
              return;
            } else if (pos.tpOrderId || pos.tp2OrderId) {
              logger.log(
                'WARN',
                `⚠️ [DUAL TP SEBAGIAN] ${pos.symbol}: Satu order TP terpasang (TP1: ${pos.tpOrderId ? '#' + pos.tpOrderId : 'GAGAL'}, TP2: ${pos.tp2OrderId ? '#' + pos.tp2OrderId : 'GAGAL'}).`,
                pos.symbol
              );
              return;
            }
          }
        } else {
          logger.log(
            'INFO',
            `ℹ️ [PARTIAL TP MIN-NOTIONAL] ${pos.symbol}: Volume/nosional pecahan ($${tp1Notional.toFixed(2)} / $${tp2Notional.toFixed(2)}) < minNotional Binance ($${prec.minNotional}). Memasang 100% Single Limit TP.`,
            pos.symbol
          );
        }
      }

      // KASUS B: Partial TP Aktif dan Tahap 1 sudah selesai -> Pasang Limit Order TP2 untuk sisa volume
      if (!isAntiMartingale && exitCfg.partialTpEnabled && pos.partialTpDone) {
        if (exitCfg.trailingTpEnabled) {
          pos.trailingTpActive = true;
          if (isLong) {
            pos.trailingRunnerPrice = Math.max(pos.trailingRunnerPrice || pos.avgEntryPrice, pos.currentPrice || pos.avgEntryPrice);
          } else {
            pos.trailingRunnerPrice = Math.min(pos.trailingRunnerPrice || pos.avgEntryPrice, pos.currentPrice || pos.avgEntryPrice);
          }
          logger.log(
            'SUCCESS',
            `🚀 [STAGE 2 TRAILING RUNNER AKTIF] ${pos.symbol} ${pos.side}: Sisa ${pos.totalQty} koin memburu profit trailing lebih dalam tanpa order limit kaku!`,
            pos.symbol
          );
          return;
        }
        const tp2Pct = exitCfg.takeProfit2Pct && exitCfg.takeProfit2Pct > 0
          ? exitCfg.takeProfit2Pct
          : exitCfg.takeProfitPct * 2;
        const tp2Price = atrMode && pos.targetTp2Price
          ? pos.targetTp2Price
          : (isLong ? pos.avgEntryPrice * (1 + tp2Pct / 100) : pos.avgEntryPrice * (1 - tp2Pct / 100));
        pos.targetTpPrice = tp2Price;
        const tpRes = await binanceFutures.placeLimitOrder(
          pos.symbol,
          closeSide,
          pos.totalQty,
          tp2Price,
          true
        );
        if (tpRes?.orderId) {
          pos.tp2OrderId = String(tpRes.orderId);
          this.auditTradeLifecycle(pos.symbol, 'TP_LIMIT_PLACED', {
            side: closeSide,
            targetTpPrice: tp2Price,
            qty: pos.totalQty,
            orderId: pos.tp2OrderId,
            status: 'ACTIVE_STAGE2',
          });
          logger.log(
            'SUCCESS',
            `🎯 [STAGE 2 LIMIT TP AKTIF] ${pos.symbol} ${pos.side}: Order Limit TP2 terpasang di Binance @ $${tp2Price.toFixed(6)} (Qty: ${pos.totalQty}, Order ID: #${pos.tp2OrderId})`,
            pos.symbol
          );
        }
        return;
      }

      // KASUS C: Single TP Biasa (100% Volume)
      const trailingAllowed = pos.strategyType === 'SMART_MONEY'
        ? (this.config.smartMoney?.trailingTpEnabled !== false)
        : exitCfg.trailingTpEnabled;
      if (trailingAllowed) {
        logger.log(
          'INFO',
          `🎯 [TRAILING TP SIAGA] ${pos.symbol}: Mode Trailing TP aktif (100% Volume). Menunggu harga mencapai target $${pos.targetTpPrice.toFixed(6)} untuk mengaktifkan trailing runner...`,
          pos.symbol
        );
        return;
      }
      const tpMult = pos.paramsSnapshot?.isLowVolumeAdjusted ? (pos.paramsSnapshot.lowVolumeTpMultiplier || 1.0) : 1.0;
      const effectiveTpPct = pos.strategyType === 'SMART_MONEY'
        ? (this.config.smartMoney?.takeProfitPct || 1.5)
        : exitCfg.takeProfitPct * tpMult;
      const tpOrderPrice = atrMode && pos.targetTpPrice
        ? pos.targetTpPrice
        : (isLong
            ? pos.avgEntryPrice * (1 + effectiveTpPct / 100)
            : pos.avgEntryPrice * (1 - effectiveTpPct / 100));
      pos.targetTpPrice = tpOrderPrice;
      const tpStartTime = Date.now();
      const tpRes = await binanceFutures.placeLimitOrder(
        pos.symbol,
        tpClosingSide,
        pos.totalQty,
        tpOrderPrice,
        true,
        pos.side === 'LONG' ? 'LONG' : 'SHORT'
      );
      const tpLatencyMs = Date.now() - tpStartTime;

      if (tpRes?.orderId) {
        pos.tpOrderId = String(tpRes.orderId);
        this.auditTradeLifecycle(pos.symbol, 'TP_LIMIT_PLACED', {
          side: tpClosingSide,
          targetTpPrice: pos.targetTpPrice,
          qty: pos.totalQty,
          orderId: pos.tpOrderId,
          status: 'ACTIVE',
        });
        logger.log(
          'SUCCESS',
          pos.isBepDefenseActive
            ? `🛡️ [BEP DEFENSE LIMIT TP] ${pos.symbol}: Limit TP terpasang @ $${pos.targetTpPrice.toFixed(6)} (${tpLatencyMs}ms | Order #${pos.tpOrderId})`
            : `🎯 [LIMIT TP AKTIF] ${pos.symbol}: Limit TP terpasang @ $${pos.targetTpPrice.toFixed(6)} (${tpLatencyMs}ms | Maker 0.02% | Order #${pos.tpOrderId})`,
          pos.symbol
        );
      } else {
        const errorDetail = tpRes?.msg || tpRes?.message || JSON.stringify(tpRes);
        logger.log(
          'ERROR',
          `❌ [LIMIT TP GAGAL] ${pos.symbol}: Gagal memasang order Take Profit di Binance. Alasan: ${errorDetail}`,
          pos.symbol
        );
      }
    } catch (err: any) {
      logger.log('ERROR', `❌ [LIMIT TP ERROR] ${pos.symbol}: ${err.message}`, pos.symbol);
      console.error(`Gagal syncLiveTakeProfitOrder untuk ${pos.symbol}:`, err.message);
    } finally {
      this.syncingTpSymbols.delete(pos.symbol);
    }
  }

  /**
   * Update trailing stop loss: tighten SL as grid fills to lock profit
   * Only tighten (lower), never relax (raise)
   */
  private updateTrailingSL(pos: ActivePosition) {
    if (!this.config.exit.trailingSlEnabled || !pos.layers || pos.partialTpDone || pos.side === 'LONG' || pos.strategyType === 'WICK_SNIPER_ANTI_MARTINGALE') return;

    const exitCfg = this.config.exit;
    const leverage = pos.leverage || this.config.leverage || 5;

    // Calculate base SL from TP return (leverage-aware)
    const tpNominal = exitCfg.takeProfitPct / 100;
    const tpReturn = tpNominal * leverage;
    const maxSLReturn = tpReturn * (exitCfg.trailingSlMaxReturnRatio || 2.5);
    const baseSLNominal = maxSLReturn / leverage;

    // Find tier based on filled layers
    const filledCount = pos.layers.filter((l) => l.status === 'FILLED').length;
    let tierPercent = 1.0;

    if (exitCfg.trailingSlTiers && Array.isArray(exitCfg.trailingSlTiers)) {
      for (let i = exitCfg.trailingSlTiers.length - 1; i >= 0; i--) {
        const tier = exitCfg.trailingSlTiers[i];
        if (filledCount >= tier.filledLayerMin) {
          tierPercent = tier.percentOfBase || 1.0;
          break;
        }
      }
    }

    const newSlPercent = baseSLNominal * tierPercent;
    const newSlPrice = pos.avgEntryPrice * (1 + newSlPercent);

    // Only tighten SL (lower it), never relax
    if (newSlPrice < pos.hardSlPrice) {
      const oldSlPrice = pos.hardSlPrice;
      pos.hardSlPrice = newSlPrice;
      logger.log(
        'INFO',
        `📉 [TRAILING SL UPDATE] ${pos.symbol}: Tightened from $${oldSlPrice.toFixed(6)} → $${newSlPrice.toFixed(6)} (Filled: ${filledCount}/${pos.layers.length} layers, SL: ${(newSlPercent * 100).toFixed(2)}%, Ratio vs TP: ${(newSlPercent / tpNominal).toFixed(2)}x)`,
        pos.symbol
      );
      this.auditTradeLifecycle(pos.symbol, 'TRAILING_SL_UPDATED', {
        filledLayers: filledCount,
        totalLayers: pos.layers.length,
        oldSlPrice,
        newSlPrice,
        newSlPercent: (newSlPercent * 100).toFixed(2),
        slTpRatio: (newSlPercent / tpNominal).toFixed(2),
        status: 'TIGHTENED',
      });
    }
  }

  /**
   * Menutup posisi secara manual di harga pasar saat ini atas instruksi pengguna
   */
  public async manualClosePosition(symbol: string): Promise<boolean> {
    const pos = this.activePositions.get(symbol);
    if (!pos) return false;
    logger.log('WARN', `⚡ [TUTUP POSISI MANUAL] Menutup posisi ${symbol} atas instruksi pengguna.`);
    await this.closePosition(pos, 'MANUAL_CLOSE', pos.currentPrice || pos.avgEntryPrice);
    this.broadcastStatus();
    return true;
  }

  public captureParamsSnapshot(): Record<string, any> {
    const isAntiM = this.config.triggerStrategy === 'WICK_SNIPER_ANTI_MARTINGALE';
    const amSpike = isAntiM ? this.getAntiMartingaleSpikeThreshold() : undefined;
    return {
      // Grid & Martingale
      marginPerLayerUsdt: this.config.grid?.marginPerLayerUsdt,
      totalLayers: this.config.grid?.totalLayers,
      layerSpacingPct: this.config.grid?.layerSpacingPct,
      martingaleMultiplier: this.config.grid?.martingaleMultiplier,
      maxTotalMarginPerCoin: this.config.grid?.maxTotalMarginPerCoin,
      maxConcurrentCoins: this.config.grid?.maxConcurrentCoins,
      sizingType: this.config.grid?.sizingType,
      arithmeticStepPct: this.config.grid?.arithmeticStepPct,
      maxMarginPerLayerCap: this.config.grid?.maxMarginPerLayerCap,
      deployAllLayersAtOnce: this.config.grid?.deployAllLayersAtOnce,
      minLayerFillDelaySeconds: this.config.grid?.minLayerFillDelaySeconds ?? 10,

      // Exit & Protection
      takeProfitPct: this.config.exit?.takeProfitPct,
      takeProfit2Pct: this.config.exit?.takeProfit2Pct,
      takeProfit3Pct: this.config.exit?.takeProfit3Pct,
      trailingTpEnabled: this.config.exit?.trailingTpEnabled,
      trailingCallbackPct: this.config.exit?.trailingCallbackPct,
      hardStopLossPct: this.config.exit?.hardStopLossPct,
      atrDynamicSlTpEnabled: this.config.exit?.atrDynamicSlTpEnabled,
      atrPeriod: this.config.exit?.atrPeriod,
      atrSlMultiplier: this.config.exit?.atrSlMultiplier,
      atrTpMultiplier: this.config.exit?.atrTpMultiplier,
      atrDeferHardStopBeforeLastLayer: this.config.exit?.atrDeferHardStopBeforeLastLayer,
      atrMinLayersToProtect: this.config.exit?.atrMinLayersToProtect,
      gridEmergencySlBufferPct: this.config.exit?.gridEmergencySlBufferPct ?? 2.5,
      maxHoldMinutes: this.config.exit?.maxHoldMinutes,
      partialTpEnabled: this.config.exit?.partialTpEnabled,
      partialTpRatio: this.config.exit?.partialTpRatio,
      ladderExitEnabled: this.config.exit?.ladderExitEnabled,
      ladderSteps: this.config.exit?.ladderSteps,
      antiMartingaleAutoLadderEnabled: this.config.exit?.antiMartingaleAutoLadderEnabled,
      antiMartingaleLadderActive: this.isAntiMartingaleLadderActive(),
      antiMartingaleLadderWrLow: this.config.exit?.antiMartingaleLadderWrLow,
      antiMartingaleLadderWrHigh: this.config.exit?.antiMartingaleLadderWrHigh,
      antiMartingaleLadderSteps: this.config.exit?.antiMartingaleLadderSteps,
      antiMartingaleLadderTp1Pct: this.config.exit?.antiMartingaleLadderTp1Pct,
      extendHoldOnRedCandleEnabled: this.config.exit?.extendHoldOnRedCandleEnabled,
      extendHoldSeconds: this.config.exit?.extendHoldSeconds,
      maxHoldExtensions: this.config.exit?.maxHoldExtensions,
      bepDefenseEnabled: this.config.exit?.bepDefenseEnabled,
      bepFinalLayerEnabled: this.config.exit?.bepFinalLayerEnabled,
      bepMaxLayersTrigger: this.config.exit?.bepMaxLayersTrigger,
      bepFastFillEnabled: this.config.exit?.bepFastFillEnabled,
      bepFastFillSeconds: this.config.exit?.bepFastFillSeconds,
      bepFastFillMinLayers: this.config.exit?.bepFastFillMinLayers,
      bepBufferPct: this.config.exit?.bepBufferPct,
      bepCooldownMinutes: this.config.exit?.bepCooldownMinutes,
      trailingSlEnabled: this.config.exit?.trailingSlEnabled,
      trailingSlMaxReturnRatio: this.config.exit?.trailingSlMaxReturnRatio,
      trailingSlTiers: this.config.exit?.trailingSlTiers,
      earlyExitMomentumEnabled: this.config.exit?.earlyExitMomentumEnabled,
      earlyExitMinBullishCandles: this.config.exit?.earlyExitMinBullishCandles,
      earlyExitMinRisePct: this.config.exit?.earlyExitMinRisePct,
      earlyExitCooldownMinutes: this.config.exit?.earlyExitCooldownMinutes,
      earlyExitMinLayersPct: this.config.exit?.earlyExitMinLayersPct,
      earlyExitMinLossSlPct: this.config.exit?.earlyExitMinLossSlPct,
      hardStopCooldownMinutes: this.config.exit?.hardStopCooldownMinutes,
      lowVolumeAdaptiveEnabled: this.config.smartMoney?.lowVolumeAdaptiveEnabled ?? this.config.exit?.lowVolumeAdaptiveEnabled ?? true,
      lowVolumeThresholdUsdt: this.config.smartMoney?.lowVolumeThresholdUsdt ?? this.config.exit?.lowVolumeThresholdUsdt ?? 20_000_000,
      lowVolumeMarginDivisor: this.config.smartMoney?.lowVolumeMarginDivisor ?? this.config.exit?.lowVolumeMarginDivisor ?? 2,
      lowVolumeSlMultiplier: this.config.smartMoney?.lowVolumeSlMultiplier ?? this.config.exit?.lowVolumeSlMultiplier ?? this.config.smartMoney?.lowVolumeSlTpMultiplier ?? 2.0,
      lowVolumeTpMultiplier: this.config.smartMoney?.lowVolumeTpMultiplier ?? this.config.exit?.lowVolumeTpMultiplier ?? 1.0,
      lowVolumeSlTpMultiplier: this.config.smartMoney?.lowVolumeSlMultiplier ?? this.config.exit?.lowVolumeSlMultiplier ?? 2.0,

      // Scanner & Filters
      momentumLongEnabled: this.config.momentumLong?.enabled,
      momentumLongMinSurgePct: this.config.momentumLong?.minSurgePct,
      momentumLongMinVolRatio: this.config.momentumLong?.minVolRatio,
      momentumLongMaxFundingRatePct: this.config.momentumLong?.maxFundingRatePct,
      momentumLongMaxRsiFilterEnabled: this.config.momentumLong?.maxRsiFilterEnabled ?? false,
      momentumLongMaxRsi1m: this.config.momentumLong?.maxRsi1m ?? 80,
      momentumLongMarginUsdt: this.config.momentumLong?.marginUsdt,
      momentumLongLeverage: this.config.momentumLong?.leverage,
      momentumLongTakeProfitPct: this.config.momentumLong?.takeProfitPct,
      momentumLongStopLossPct: this.config.momentumLong?.stopLossPct,
      momentumLongTrailingTpEnabled: this.config.momentumLong?.trailingTpEnabled,
      momentumLongTrailingActivationPct: this.config.momentumLong?.trailingActivationPct,
      momentumLongTrailingCallbackPct: this.config.momentumLong?.trailingCallbackPct,
      momentumLongMaxHoldMinutes: this.config.momentumLong?.maxHoldMinutes,
      momentumLongCooldownMinutes: this.config.momentumLong?.cooldownMinutes,
      spikeMinPercent: isAntiM ? (amSpike?.threshold ?? this.config.scanner?.spikeMinPercent) : this.config.scanner?.spikeMinPercent,
      dynamicWeekendSpikeEnabled: isAntiM ? (this.config.scanner?.dynamicWeekendSpikeEnabled !== false) : (this.config.scanner?.dynamicWeekendSpikeEnabled ?? true),
      dynamicSpikePeriod: isAntiM ? amSpike?.periodName : undefined,
      dynamicSpikeDayWib: isAntiM ? amSpike?.wibDayName : undefined,
      spikeLookbackSeconds: this.config.scanner?.spikeLookbackSeconds,
      volumeSpikeMultiplier: this.config.scanner?.volumeSpikeMultiplier,
      min24hVolumeUsdt: this.config.scanner?.min24hVolumeUsdt,
      max24hVolumeUsdt: this.config.scanner?.max24hVolumeUsdt,
      max24hChangePct: this.config.scanner?.max24hChangePct,
      min24hChangePct: this.config.scanner?.min24hChangePct,
      fundingRateFilterEnabled: this.config.scanner?.fundingRateFilterEnabled,
      minFundingRatePct: this.config.scanner?.minFundingRatePct,
      maxFundingRatePct: this.config.scanner?.maxFundingRatePct,
      maxSpreadPct: this.config.scanner?.maxSpreadPct,
      cooldownMinutes: this.config.scanner?.cooldownMinutes,
      skipBottomRejectionEnabled: this.config.scanner?.skipBottomRejectionEnabled,
      bottomRejectionMinRangePct: this.config.scanner?.bottomRejectionMinRangePct,
      bottomRejectionWickRatio: this.config.scanner?.bottomRejectionWickRatio,
      upperWickPullbackEnabled: this.config.scanner?.upperWickPullbackEnabled,
      upperWickPullbackMinPct: this.config.scanner?.upperWickPullbackMinPct,
      upperWickPullbackMaxWaitSeconds: this.config.scanner?.upperWickPullbackMaxWaitSeconds,
      upperWickCooldownMinutes: this.config.scanner?.upperWickCooldownMinutes,
      tradeGapFilterEnabled: this.config.scanner?.tradeGapFilterEnabled,
      maxTradeGapSeconds: this.config.scanner?.maxTradeGapSeconds,
      tradeGapCooldownMinutes: this.config.scanner?.tradeGapCooldownMinutes,
      minRsi1m: this.config.scanner?.minRsi1m,
      minRsiCooldownMinutes: this.config.scanner?.minRsiCooldownMinutes,
      maxRsi1m: this.config.scanner?.maxRsi1m,
      maxRsiCooldownMinutes: this.config.scanner?.maxRsiCooldownMinutes,
      smartTraderFilterEnabled: this.config.scanner?.smartTraderFilterEnabled !== false,
      smartTraderMinLongPct: this.config.scanner?.smartTraderMinLongPct ?? 55,
      smartTraderBlockIfUnavailable: this.config.scanner?.smartTraderBlockIfUnavailable !== false,
      smartTraderCooldownMinutes: this.config.scanner?.smartTraderCooldownMinutes ?? 5,
      minVolRatio: this.config.scanner?.minVolRatio,
      minVolRatioCooldownMinutes: this.config.scanner?.minVolRatioCooldownMinutes,
      maxVolRatio: this.config.scanner?.maxVolRatio,
      maxVolRatioCooldownMinutes: this.config.scanner?.maxVolRatioCooldownMinutes,
      emaTrendFilterEnabled: this.config.scanner?.emaTrendFilterEnabled,
      emaTrendFastPeriod: this.config.scanner?.emaTrendFastPeriod,
      emaTrendSlowPeriod: this.config.scanner?.emaTrendSlowPeriod,
      tradeQualityScoringEnabled: this.config.scanner?.tradeQualityScoringEnabled,
      tradeQualityThreshold: this.config.scanner?.tradeQualityThreshold,
      whitelistEnabled: this.config.scanner?.whitelistEnabled,
      whitelistSymbols: this.config.scanner?.whitelistSymbols,
      exhaustionModeEnabled: this.config.scanner?.exhaustionModeEnabled,
      exhaustionMin24hChangePct: this.config.scanner?.exhaustionMin24hChangePct,
      exhaustionMin24hVolumeUsdt: this.config.scanner?.exhaustionMin24hVolumeUsdt,
      exhaustionTimeframe: this.config.scanner?.exhaustionTimeframe,
      exhaustionMaPeriod: this.config.scanner?.exhaustionMaPeriod,
      exhaustionMinDeviationPct: this.config.scanner?.exhaustionMinDeviationPct,
      exhaustionMinCandleRangePct: this.config.scanner?.exhaustionMinCandleRangePct,
      exhaustionMinVolMultiplier: this.config.scanner?.exhaustionMinVolMultiplier,

      // Account & Risk
      tradingMode: this.config.tradingMode,
      leverage: this.config.leverage,
      marginType: this.config.marginType,
      dataSource: this.config.scanner?.dataSource,
      maxDailyLossUsdt: this.config.risk?.maxDailyLossUsdt,
      minSafetyBalanceUsdt: this.config.risk?.minSafetyBalanceUsdt,
      sessionAtEntry: this.isWithinTradingSchedule().activeSessionName || '24/7',
      btcTrendStatus: this.snapshotBtcTrend(),
      btcCondition: this.formatBtcCondition(this.snapshotBtcTrend()),
    };
  }

  /**
   * Menutup posisi dan mencatat realized PnL
   */
  public async closePosition(
    pos: ActivePosition,
    reason: ClosedTrade['exitReason'],
    closePrice: number
  ) {
    if (this.closingSymbols.has(pos.symbol)) {
      logger.log('WARN', `⚠️ [DUPLIKAT DIHINDARI] Posisi ${pos.symbol} sudah dalam proses penutupan.`, pos.symbol);
      return;
    }
    if (pos.status === 'CLOSING' || pos.status === 'CLOSED') {
      logger.log('WARN', `⚠️ [DUPLIKAT DIHINDARI] Posisi ${pos.symbol} sudah dalam proses penutupan (status: ${pos.status}).`, pos.symbol);
      return;
    }

    this.closingSymbols.add(pos.symbol);
    pos.status = 'CLOSING';

    try {
      const isLong = pos.side === 'LONG';
      const durationSeconds = Math.round((Date.now() - pos.openedAt) / 1000);
      const pnl = isLong ? (closePrice - pos.avgEntryPrice) * pos.totalQty : (pos.avgEntryPrice - closePrice) * pos.totalQty;
      const finalRealizedPnl = Math.round((pnl + (pos.partialRealizedPnl || 0)) * 100) / 100;
      const pnlPct = Math.round(((isLong ? (closePrice - pos.avgEntryPrice) : (pos.avgEntryPrice - closePrice)) / pos.avgEntryPrice) * pos.leverage * 1000) / 10;

      const filledLayersAtClose = (pos.layers || []).filter((l) => l.status === 'FILLED');
      const totalTradeMarginForRoe = filledLayersAtClose.length > 0
        ? filledLayersAtClose.reduce((sum, l) => sum + (l.marginUsdt || 0), 0)
        : pos.totalMarginUsed;
      const calcRoePct = (realizedUsdt: number): number => {
        const base = totalTradeMarginForRoe > 0 ? totalTradeMarginForRoe : (pos.totalMarginUsed > 0 ? pos.totalMarginUsed : 1);
        return Math.round((realizedUsdt / base) * 1000) / 10;
      };

      let actualExitPrice = closePrice;
      let actualRealizedPnl = finalRealizedPnl;
      let actualPnlPct = pnlPct;
      let actualFee = 0;
      let closeResOrderId: string | undefined = undefined;
      const isLiveTrade = this.config.tradingMode === 'LIVE' && pos.strategyType !== 'MOMENTUM_LONG';
      const isPaperTrade = !isLiveTrade;

      if (isLiveTrade) {
        // 1. Batalkan semua antrean order (TP & pending grid layers) terlebih dahulu
        const cancelStart = Date.now();
        await binanceFutures.cancelAllOrders(pos.symbol).catch(() => { });
        const cancelMs = Date.now() - cancelStart;
        const pendingCount = (pos.layers || []).filter(l => l.status === 'PENDING').length;
        logger.log(
          'INFO',
          `🧹 [CLEANUP COMPLETE] ${pos.symbol}: Seluruh sisa antrean order di Binance berhasil dibatalkan (${cancelMs}ms | ${pendingCount} layer pending dilepas). Tidak ada order tersangkut.`,
          pos.symbol
        );

        // 2. Ambil posisi riil di Binance setelah order dibatalkan untuk menghindari race condition
        let realPos: any = null;
        try {
          realPos = await binanceFutures.getOpenPosition(pos.symbol);
        } catch (e: any) {
          console.warn(`[closePosition] Gagal cek posisi riil ${pos.symbol}:`, e.message);
        }

        const isPositionAlreadyClosed = !realPos || Math.abs(realPos.positionAmt) === 0;
        const binanceAmt = realPos ? Math.abs(realPos.positionAmt) : 0;
        let closeQty = binanceAmt > 0 ? binanceAmt : pos.totalQty;

        // Proteksi Anti-Panic TP: Jika reason adalah TAKE_PROFIT pada mode LIVE tetapi posisi ternyata MASIH AKTIF di Binance,
        // DILARANG melempar Market Order terburu-buru yang memicu kerugian fee & slippage!
        // Kembalikan status SNIPING dan pasang ulang Limit TP Maker.
        if (reason === 'TAKE_PROFIT' && !isPositionAlreadyClosed && binanceAmt > 0) {
          logger.log(
            'WARN',
            `⚠️ [ANTI-PANIC TP] ${pos.symbol}: Permintaan Take Profit dibatalkan dari penutupan market karena posisi masih aktif (${binanceAmt} kontrak). Menyinkronkan Limit TP Maker kembali...`,
            pos.symbol
          );
          pos.status = 'SNIPING';
          this.closingSymbols.delete(pos.symbol);
          await this.syncLiveTakeProfitOrder(pos);
          return;
        }

        // Gembok Anti-Minus Trailing TP: Jika alasan adalah TRAILING_TP namun posisi masih aktif di Binance dan harga pasar riil sudah >= Modal (rugi untuk SHORT),
        // DILARANG melempar Market Order rugi! Batalkan penutupan market, kembalikan ke status SNIPING & pasang ulang Limit TP Maker.
        const currentMktPrice = pos.currentPrice || closePrice;
        const entryRef = (realPos?.entryPrice && realPos.entryPrice > 0) ? realPos.entryPrice : pos.avgEntryPrice;
        const trailingWouldCloseAtLoss = isLong ? currentMktPrice <= entryRef : currentMktPrice >= entryRef;
        if (reason === 'TRAILING_TP' && !isPositionAlreadyClosed && binanceAmt > 0 && trailingWouldCloseAtLoss) {
          logger.log(
            'WARN',
            `🛡️ [GEMBOK TRAILING TP] ${pos.symbol}: Eksekusi Trailing TP dibatalkan karena harga pasar ($${currentMktPrice.toFixed(6)}) sudah >= Modal ($${entryRef.toFixed(6)}). Menolak tutup rugi, Limit TP Maker dipasang kembali!`,
            pos.symbol
          );
          pos.status = 'SNIPING';
          pos.trailingTpActive = false;
          pos.trailingRunnerPrice = undefined;
          pos.peakPnlPct = 0;
          this.closingSymbols.delete(pos.symbol);
          await this.syncLiveTakeProfitOrder(pos);
          return;
        }

        // Anti-Orphan Sync: Jika ada layer baru yang terisi saat harga spike, sinkronkan totalQty memori ke riil Binance
        if (binanceAmt > 0 && Math.abs(binanceAmt - pos.totalQty) > 0.000001) {
          logger.log(
            'WARN',
            `🔄 [ANTI-ORPHAN SYNC] ${pos.symbol}: Sinkronisasi qty closing dari memori (${pos.totalQty}) ke riil Binance (${binanceAmt}) krn race-condition layer fill saat close/SL.`,
            pos.symbol
          );
          pos.totalQty = binanceAmt;
          if (realPos.entryPrice && realPos.entryPrice > 0) {
            pos.avgEntryPrice = realPos.entryPrice;
            pos.totalMarginUsed = (pos.totalQty * pos.avgEntryPrice) / pos.leverage;
          }
        }

        const isRealLong = realPos
          ? (realPos.positionSide === 'LONG' || (realPos.positionSide === 'BOTH' && realPos.positionAmt > 0))
          : isLong;
        const actualClosingSide: 'BUY' | 'SELL' = isRealLong ? 'SELL' : 'BUY';
        const actualOpeningSide: 'BUY' | 'SELL' = isRealLong ? 'BUY' : 'SELL';

        this.auditTradeLifecycle(pos.symbol, 'FULL_CLOSE_REQUESTED', {
          side: actualClosingSide,
          qty: closeQty,
          reason,
          closePrice,
          status: 'SENT',
        });

        let fillExitPrice = 0;
        let execQty = 0;

        if (!isPositionAlreadyClosed && closeQty > 0) {
          this.auditOrderEvent(pos.symbol, 'CLOSE_POSITION_REQUESTED', {
            side: actualClosingSide,
            qty: closeQty,
            reason,
            closePrice,
            status: 'SENT',
          });
          const closeStartTime = Date.now();
          const closeRes = await binanceFutures.closePositionMarket(pos.symbol, actualClosingSide, closeQty);
          const closeLatencyMs = Date.now() - closeStartTime;
          if (closeRes?.orderId) {
            closeResOrderId = String(closeRes.orderId);
            logger.log(
              'INFO',
              `⚡ [EXEC SPEED] ${pos.symbol}: Order penutupan market ${actualClosingSide} diterima Binance dalam ${closeLatencyMs}ms (Order #${closeResOrderId})`,
              pos.symbol
            );
          }
          execQty = parseFloat(closeRes?.executedQty || '0');
          const cumQuote = parseFloat(closeRes?.cumQuote || '0');
          fillExitPrice = parseFloat(closeRes?.avgPrice || '0');
          if ((!fillExitPrice || fillExitPrice <= 0) && execQty > 0 && cumQuote > 0) {
            fillExitPrice = cumQuote / execQty;
          }

          if (fillExitPrice > 0) {
            actualExitPrice = fillExitPrice;
          }
        }

        await new Promise((resolve) => setTimeout(resolve, 800));

        let confirmedClose = false;
        try {
          const minTime = pos.openedAt - 120000;
          // Trade penutup bisa belum muncul di userTrades setelah 800ms -> retry singkat
          let recentTrades: any[] = [];
          for (let attempt = 0; attempt < 4; attempt++) {
            recentTrades = await binanceFutures.getUserTrades(pos.symbol, 100, minTime);
            const hasClosingTrade = recentTrades.some((tr: any) => tr.side === actualClosingSide && tr.time && tr.time >= minTime);
            if (hasClosingTrade) break;
            if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 700));
          }
          const freshClosingTrades = recentTrades.filter((tr: any) => tr.side === actualClosingSide && tr.time && tr.time >= minTime);

          if (pos.tpOrderId || pos.tp2OrderId || pos.lastTpOrderId) {
            const tpMatches = recentTrades.filter(
              (tr: any) =>
                (pos.tpOrderId && String(tr.orderId) === String(pos.tpOrderId)) ||
                (pos.tp2OrderId && String(tr.orderId) === String(pos.tp2OrderId)) ||
                (pos.lastTpOrderId && String(tr.orderId) === String(pos.lastTpOrderId))
            );
            if (tpMatches.length > 0) {
              confirmedClose = true;
            }
          }

          if (!confirmedClose && closeResOrderId) {
            const orderMatches = recentTrades.filter((tr: any) => String(tr.orderId) === String(closeResOrderId));
            if (orderMatches.length > 0) {
              confirmedClose = true;
            }
          }

          if (!confirmedClose && freshClosingTrades.length > 0) {
            confirmedClose = true;
          }

          let realPosAfterClose: any = null;
          try {
            realPosAfterClose = await binanceFutures.getOpenPosition(pos.symbol);
          } catch (e: any) {
            console.warn(`[closePosition] Gagal cek posisi riil pasca close ${pos.symbol}:`, e.message);
          }

          if (realPosAfterClose && Math.abs(realPosAfterClose.positionAmt) === 0) {
            confirmedClose = true;
          } else if (realPosAfterClose && Math.abs(realPosAfterClose.positionAmt) > 0) {
            const leftoverQty = Math.abs(realPosAfterClose.positionAmt);
            logger.log(
              'WARN',
              `🧹 [ORPHAN SWEEPER] ${pos.symbol}: Masih tersisa ${leftoverQty} kontrak di Binance setelah close. Menjalankan emergency sweep...`,
              pos.symbol
            );
            telegram.notifyEmergencyAlert(
              'Orphan Sweeper Terpicu 🧹',
              `Tersisa ${leftoverQty} kontrak pada ${pos.symbol} di Binance setelah close. Bot menjalankan emergency sweep market order.`,
              pos.symbol
            );
            try {
              const sweepSide: 'BUY' | 'SELL' = realPosAfterClose.positionAmt > 0 ? 'SELL' : 'BUY';
              await binanceFutures.closePositionMarket(pos.symbol, sweepSide, leftoverQty);
              await new Promise((resolve) => setTimeout(resolve, 600));
              realPosAfterClose = await binanceFutures.getOpenPosition(pos.symbol);
              if (!realPosAfterClose || Math.abs(realPosAfterClose.positionAmt) === 0) {
                confirmedClose = true;
              } else {
                confirmedClose = false;
              }
            } catch (sweepErr: any) {
              console.error(`[ORPHAN SWEEPER] Gagal sweep sisa posisi ${pos.symbol}:`, sweepErr.message);
              confirmedClose = false;
            }
          }

          if (!confirmedClose) {
            if (realPosAfterClose && Math.abs(realPosAfterClose.positionAmt) > 0) {
              pos.totalQty = Math.abs(realPosAfterClose.positionAmt);
            }
            logger.log(
              'WARN',
              `⚠️ [CLOSE NOT CONFIRMED] Posisi ${pos.symbol} belum terkonfirmasi tertutup di Binance. Local state tetap aktif agar tidak orphan.`,
              pos.symbol
            );
            telegram.notifyEmergencyAlert(
              'Posisi Belum Terkonfirmasi Tertutup di Binance ⚠️',
              `Order close untuk ${pos.symbol} belum terkonfirmasi di Binance. Local state tetap aktif agar tidak menjadi orphan. Bot akan mencoba rekonsiliasi otomatis.`,
              pos.symbol
            );
            this.auditOrderEvent(pos.symbol, 'CLOSE_NOT_CONFIRMED', {
              reason,
              closePrice,
              status: 'PENDING',
            });
            pos.status = 'SNIPING';
            return;
          }

          this.auditOrderEvent(pos.symbol, 'CLOSE_CONFIRMED', {
            reason,
            closePrice,
            actualExitPrice,
            status: 'CONFIRMED',
          });
          this.auditTradeLifecycle(pos.symbol, 'FULL_CLOSE_CONFIRMED', {
            side: actualClosingSide,
            reason,
            actualExitPrice,
            realizedPnl: actualRealizedPnl,
            status: 'CONFIRMED',
          });

          if (recentTrades.length > 0) {
            let closingTrades: any[] = [];
            if (pos.partialTpDone) {
              // Jika pernah Partial TP, seluruh fill pada arah penutupan sejak posisi dibuka dihitung.
              closingTrades = recentTrades.filter(
                (tr: any) => tr.side === actualClosingSide && tr.time && tr.time >= minTime
              );
            } else if (pos.tpOrderId || pos.tp2OrderId || pos.lastTpOrderId) {
              closingTrades = recentTrades.filter(
                (tr: any) =>
                  (pos.tpOrderId && String(tr.orderId) === String(pos.tpOrderId)) ||
                  (pos.tp2OrderId && String(tr.orderId) === String(pos.tp2OrderId)) ||
                  (pos.lastTpOrderId && String(tr.orderId) === String(pos.lastTpOrderId))
              );
            }
            if (closingTrades.length === 0 && closeResOrderId) {
              closingTrades = recentTrades.filter((tr: any) => String(tr.orderId) === String(closeResOrderId));
            }
            if (closingTrades.length === 0) {
              closingTrades = recentTrades.filter(
                (tr: any) => tr.side === actualClosingSide && tr.time && tr.time >= minTime
              );
            }

            if (closingTrades.length === 0 && (pos.tp2OrderId || pos.tpOrderId || pos.lastTpOrderId)) {
              try {
                const targetOid = pos.tp2OrderId || pos.tpOrderId || pos.lastTpOrderId;
                const tpOrder = await binanceFutures.getOrder(pos.symbol, targetOid!);
                if (tpOrder && parseFloat(tpOrder.avgPrice || '0') > 0) {
                  actualExitPrice = parseFloat(tpOrder.avgPrice);
                }
              } catch { }
            }

            if (closingTrades.length > 0) {
              let binancePnlSum = 0;
              let binanceFeeSum = 0;
              let totalTradedQty = 0;
              let totalTradedQuote = 0;

              // Ambil harga BNB jika ada komisi yang dibayar dengan BNB untuk konversi akurat ke USDT
              let bnbPrice = 0;
              const hasBnbFee = closingTrades.some((tr: any) => tr.commissionAsset === 'BNB') ||
                recentTrades.some((tr: any) => tr.side === actualOpeningSide && tr.time && tr.time >= minTime && tr.commissionAsset === 'BNB');
              if (hasBnbFee) {
                bnbPrice = await binanceFutures.getBnbPrice();
              }

              for (const tr of closingTrades) {
                binancePnlSum += parseFloat(tr.realizedPnl || '0');
                const rawComm = parseFloat(tr.commission || '0');
                const feeInUsdt = tr.commissionAsset === 'BNB' ? rawComm * (bnbPrice || 600) : rawComm;
                binanceFeeSum += feeInUsdt;
                const tQty = parseFloat(tr.qty || '0');
                const tPrice = parseFloat(tr.price || '0');
                totalTradedQty += tQty;
                totalTradedQuote += tQty * tPrice;
              }

              const openingTrades = recentTrades.filter(
                (tr: any) => tr.side === actualOpeningSide && tr.time && tr.time >= minTime
              );
              for (const otr of openingTrades) {
                const rawComm = parseFloat(otr.commission || '0');
                const feeInUsdt = otr.commissionAsset === 'BNB' ? rawComm * (bnbPrice || 600) : rawComm;
                binanceFeeSum += feeInUsdt;
              }

              if (totalTradedQty > 0) {
                actualExitPrice = totalTradedQuote / totalTradedQty;
              }

              actualFee = Math.round(binanceFeeSum * 1000) / 1000;
              const filledLayers = (pos.layers || []).filter((l) => l.status === 'FILLED');
              const totalExpectedQty = filledLayers.length > 0
                ? filledLayers.reduce((sum, l) => sum + l.qty, 0)
                : pos.totalQty;
              const isPartialMissing = pos.partialTpDone && (pos.partialRealizedPnl || 0) > 0 && totalTradedQty < totalExpectedQty * 0.8;
              const netBinancePnl = binancePnlSum - actualFee + (isPartialMissing ? (pos.partialRealizedPnl || 0) : 0);
              actualRealizedPnl = Math.round(netBinancePnl * 100) / 100;
              actualPnlPct = calcRoePct(actualRealizedPnl);

              const isTpOrderMatch = pos.tpOrderId || pos.tp2OrderId || pos.lastTpOrderId
                ? closingTrades.some(
                    (tr: any) =>
                      (pos.tpOrderId && String(tr.orderId) === String(pos.tpOrderId)) ||
                      (pos.tp2OrderId && String(tr.orderId) === String(pos.tp2OrderId)) ||
                      (pos.lastTpOrderId && String(tr.orderId) === String(pos.lastTpOrderId))
                  )
                : false;

              if (reason === 'TAKE_PROFIT' && isPositionAlreadyClosed && !isTpOrderMatch) {
                reason = 'MANUAL_CLOSE';
                logger.log('INFO', `⚡ [MANUAL CLOSE TERDETEKSI] ${pos.symbol}: Posisi ditutup secara manual di Binance.`, pos.symbol);
              } else if ((reason === 'TAKE_PROFIT' || reason === 'TRAILING_TP' || reason === 'BEP_DEFENSE' || reason === 'LADDER_BEP' || reason === 'LADDER_TP') && actualRealizedPnl < 0) {
                const origReason = reason;
                reason = 'FEE_LOSS_EXIT';
                logger.log(
                  'WARN',
                  `💸 [FEE / SLIPPAGE > PROFIT] ${pos.symbol}: ${origReason === 'LADDER_BEP' ? 'Ladder BEP' : origReason === 'LADDER_TP' ? 'Ladder TP' : origReason === 'BEP_DEFENSE' ? 'BEP Defense' : origReason === 'TRAILING_TP' ? 'Trailing TP' : 'TP'} tereksekusi tapi PnL riil -$${Math.abs(actualRealizedPnl).toFixed(2)} (fee/slippage melebihi profit). Margin: $${pos.totalMarginUsed.toFixed(2)}`,
                  pos.symbol
                );
              }

              logger.log(
                actualRealizedPnl >= 0 ? 'SUCCESS' : 'WARN',
                `📊 [BINANCE PNL SYNC] ${pos.symbol}: Entry Riil: $${pos.avgEntryPrice.toFixed(6)} | Exit Riil: $${actualExitPrice.toFixed(6)} | Gross: $${binancePnlSum.toFixed(4)} | Fee: $${actualFee.toFixed(4)} USDT | Net PnL: ${actualRealizedPnl >= 0 ? '+' : ''}$${actualRealizedPnl.toFixed(2)} USDT`,
                pos.symbol
              );
            } else if (fillExitPrice > 0) {
              const grossPnl = (isRealLong ? fillExitPrice - pos.avgEntryPrice : pos.avgEntryPrice - fillExitPrice) * (execQty > 0 ? execQty : pos.totalQty);
              const estFee = (pos.avgEntryPrice + fillExitPrice) * (execQty > 0 ? execQty : pos.totalQty) * 0.00045;
              actualFee = Math.round(estFee * 1000) / 1000;
              actualRealizedPnl = Math.round((grossPnl - actualFee + (pos.partialRealizedPnl || 0)) * 100) / 100;
              actualPnlPct = calcRoePct(actualRealizedPnl);
            } else {
              const grossPnl = pnl;
              const estFee = (pos.avgEntryPrice + closePrice) * pos.totalQty * 0.00045;
              actualFee = Math.round(estFee * 1000) / 1000;
              actualRealizedPnl = Math.round((grossPnl - actualFee + (pos.partialRealizedPnl || 0)) * 100) / 100;
              actualPnlPct = calcRoePct(actualRealizedPnl);
            }

            // Final sweep: Batalkan seluruh sisa order di Binance agar tidak ada order liar tertinggal
            await binanceFutures.cancelAllOrders(pos.symbol).catch(() => { });
          } else {
            // userTrades kosong (error/belum terindeks): jangan simpan PnL kotor tanpa fee
            const fbLayers = (pos.layers || []).filter((l) => l.status === 'FILLED');
            const fbTotalQty = fbLayers.length > 0 ? fbLayers.reduce((sum, l) => sum + l.qty, 0) : pos.totalQty;
            const exitFeeRate = (reason === 'TAKE_PROFIT' || reason === 'BEP_DEFENSE' || reason === 'LADDER_BEP' || reason === 'LADDER_TP') ? 0.0002 : 0.0005;
            const estFee = pos.avgEntryPrice * fbTotalQty * 0.0005 + closePrice * fbTotalQty * exitFeeRate;
            actualFee = Math.round(estFee * 1000) / 1000;
            actualRealizedPnl = Math.round((pnl + (pos.partialRealizedPnl || 0) - actualFee) * 100) / 100;
            actualPnlPct = calcRoePct(actualRealizedPnl);
            logger.log(
              'WARN',
              `⚠️ [PNL ESTIMASI] ${pos.symbol}: userTrades Binance kosong setelah retry. PnL dihitung lokal dengan estimasi fee $${actualFee.toFixed(3)} (bisa beda tipis dari Binance).`,
              pos.symbol
            );
          }
        } catch (e: any) {
          console.warn(`[Sync PnL] Menggunakan kalkulasi lokal: ${e.message}`);
        }
      } else {
        // Mode PAPER TRADING: Potong estimasi komisi riil Binance (round-trip ~0.07% notional)
        const filledPaperLayers = (pos.layers || []).filter((l) => l.status === 'FILLED');
        const paperTradeQty = filledPaperLayers.length > 0
          ? parseFloat(binanceFutures.formatQty(pos.symbol, filledPaperLayers.reduce((sum, l) => sum + l.qty, 0)))
          : pos.totalQty;
        const paperTradeMargin = filledPaperLayers.length > 0
          ? Math.round(filledPaperLayers.reduce((sum, l) => sum + l.marginUsdt, 0) * 100) / 100
          : pos.totalMarginUsed;

        const partialQty = (pos.partialTpDone && paperTradeQty > pos.totalQty) ? (paperTradeQty - pos.totalQty) : 0;
        const entryFee = pos.avgEntryPrice * paperTradeQty * 0.00035;
        const isMakerExit = reason === 'TAKE_PROFIT' || reason === 'BEP_DEFENSE' || reason === 'LADDER_BEP' || reason === 'LADDER_TP';
        const exitFee = (partialQty * pos.avgEntryPrice * 0.0002) + (closePrice * pos.totalQty * (isMakerExit ? 0.0002 : 0.0005));
        actualFee = Math.round((entryFee + exitFee) * 1000) / 1000;
        actualRealizedPnl = Math.round((finalRealizedPnl - actualFee) * 100) / 100;
        const marginBase = paperTradeMargin > 0 ? paperTradeMargin : (pos.totalMarginUsed > 0 ? pos.totalMarginUsed : 1);
        actualPnlPct = Math.round((actualRealizedPnl / marginBase) * 1000) / 10;

        // Hitung rata-rata tertimbang exit price jika ada partial TP
        if (pos.partialTpDone && partialQty > 0) {
          const tpRatioPct = (this.config.exit.takeProfitPct || 1) / 100;
          const partialPrice = pos.partialExitPrice || pos.avgEntryPrice * (pos.side === 'LONG' ? (1 + tpRatioPct) : (1 - tpRatioPct));
          actualExitPrice = ((partialQty * partialPrice) + (pos.totalQty * closePrice)) / paperTradeQty;
        }

        // Hindari double-credit virtualBalance: saat Stage 1 Partial TP, partialPnl sudah dikreditkan.
        // Saat penutupan sisa posisi, hanya kreditkan selisih PnL akhir ke virtualBalance.
        const incrementalPnl = pos.partialTpDone
          ? Math.round((actualRealizedPnl - (pos.partialRealizedPnl || 0)) * 100) / 100
          : actualRealizedPnl;
        this.virtualBalance += incrementalPnl;
      }

      const filledLayers = (pos.layers || []).filter((l) => l.status === 'FILLED');
      const filledLayersCount = filledLayers.length;
      const totalLayersCount = (pos.layers || []).length;
      const totalTradeQty = filledLayers.length > 0
        ? parseFloat(binanceFutures.formatQty(pos.symbol, filledLayers.reduce((sum, l) => sum + l.qty, 0)))
        : pos.totalQty;
      const totalTradeMargin = filledLayers.length > 0
        ? Math.round(filledLayers.reduce((sum, l) => sum + l.marginUsdt, 0) * 100) / 100
        : pos.totalMarginUsed;

      const isLongTrade = pos.side === 'LONG';
      const finalHighest = Math.max(pos.highestPrice || pos.avgEntryPrice, actualExitPrice, pos.currentPrice || pos.avgEntryPrice);
      const finalLowest = Math.min(pos.lowestPrice || pos.avgEntryPrice, actualExitPrice, pos.currentPrice || pos.avgEntryPrice);
      pos.highestPrice = finalHighest;
      pos.lowestPrice = finalLowest;

      const mfePct = isLongTrade
        ? parseFloat((((finalHighest - pos.avgEntryPrice) / pos.avgEntryPrice) * 100).toFixed(2))
        : parseFloat((((pos.avgEntryPrice - finalLowest) / pos.avgEntryPrice) * 100).toFixed(2));
      const maePct = isLongTrade
        ? parseFloat((((finalLowest - pos.avgEntryPrice) / pos.avgEntryPrice) * 100).toFixed(2))
        : parseFloat((((pos.avgEntryPrice - finalHighest) / pos.avgEntryPrice) * 100).toFixed(2));

      // Fallback RSI jika marketSnapshot.rsi1m masih undefined saat trade ditutup
      const finalMarketSnapshot: MarketSnapshot | undefined = pos.marketSnapshot ? { ...pos.marketSnapshot } : undefined;
      if (finalMarketSnapshot && finalMarketSnapshot.rsi1m === undefined && pos.layers && pos.layers.length > 0) {
        const fallbackLayerRsi = pos.layers.find((l) => l.rsi !== undefined)?.rsi;
        if (fallbackLayerRsi !== undefined) {
          finalMarketSnapshot.rsi1m = fallbackLayerRsi;
        }
      }

      const finalBtcSnap = this.snapshotBtcTrend(pos.btcTrendStatus || pos.paramsSnapshot?.btcTrendStatus);
      const trade: ClosedTrade = {
        id: `${this.userId}_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 6)}`,
        symbol: pos.symbol,
        side: pos.side,
        entryPrice: parseFloat(binanceFutures.formatPrice(pos.symbol, pos.avgEntryPrice)),
        exitPrice: parseFloat(binanceFutures.formatPrice(pos.symbol, actualExitPrice)),
        qty: totalTradeQty,
        marginUsed: totalTradeMargin,
        realizedPnl: actualRealizedPnl,
        grossPnl: Math.round((actualRealizedPnl + actualFee) * 100) / 100,
        fee: actualFee,
        pnlPct: actualPnlPct,
        durationSeconds,
        exitReason: reason,
        isPaper: isPaperTrade,
        closedAt: (() => {
          const d = new Date();
          const p = (n: number) => String(n).padStart(2, '0');
          return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
        })(),
        timestamp: Date.now(),
        layersFilled: `${filledLayersCount}/${totalLayersCount}`,
        layersDetail: (pos.layers || []).map((l) => ({
          layerIndex: l.layerIndex,
          price: l.price,
          qty: l.qty,
          marginUsdt: l.marginUsdt,
          volumeUsdt: l.volumeUsdt ?? parseFloat(((l.price || 0) * (l.qty || 0)).toFixed(2)),
          vol24hUsdt: l.vol24hUsdt,
          rsi: l.rsi,
          marketVolume1mUsdt: l.marketVolume1mUsdt,
          ema: l.ema,
          emaRelation: l.emaRelation,
          emaDesc: l.emaDesc,
          status: l.status === 'PENDING' ? 'CANCELLED' : l.status,
          filledAt: l.filledAt,
        })),
        strategyType: pos.strategyType || (pos.smartMoneyFlowStatus ? 'SMART_MONEY' : 'WICK_SNIPER'),
        smartMoneyFlowStatus: pos.smartMoneyFlowStatus,
        slDescription: pos.slDescription,
        entryReason: pos.entryReason || pos.paramsSnapshot?.entryReason || pos.paramsSnapshot?.signalReason,
        isExhaustion: pos.isExhaustion || pos.paramsSnapshot?.isExhaustion,
        exhaustionDetail: pos.exhaustionDetail || pos.paramsSnapshot?.exhaustionDetail,
        highestPrice: parseFloat(binanceFutures.formatPrice(pos.symbol, finalHighest)),
        lowestPrice: parseFloat(binanceFutures.formatPrice(pos.symbol, finalLowest)),
        mfePct,
        maePct: pos.maxAdversePnlPct !== undefined ? pos.maxAdversePnlPct : maePct,
        paramsSnapshot: {
          ...(pos.paramsSnapshot || this.captureParamsSnapshot()),
          highestPrice: parseFloat(binanceFutures.formatPrice(pos.symbol, finalHighest)),
          lowestPrice: parseFloat(binanceFutures.formatPrice(pos.symbol, finalLowest)),
          mfePct,
          maePct: pos.maxAdversePnlPct !== undefined ? pos.maxAdversePnlPct : maePct,
          ...(pos.smartMoneyFlowStatus ? { smartMoneyFlowStatus: pos.smartMoneyFlowStatus } : {}),
          ...(pos.slDescription ? { slDescription: pos.slDescription } : {}),
          ...(finalMarketSnapshot ? { marketSnapshot: finalMarketSnapshot } : {}),
          side: pos.side,
          strategy: pos.strategyType || (pos.smartMoneyFlowStatus ? 'SMART_MONEY' : 'WICK_SNIPER'),
          ...(pos.isExhaustion || pos.paramsSnapshot?.isExhaustion ? {
            isExhaustion: true,
            exhaustionDetail: pos.exhaustionDetail || pos.paramsSnapshot?.exhaustionDetail,
          } : {}),
          targetTpPrice: pos.targetTpPrice,
          targetTp2Price: pos.targetTp2Price,
          hardSlPrice: pos.hardSlPrice,
          btcTrendStatus: finalBtcSnap,
          btcCondition: this.formatBtcCondition(finalBtcSnap),
          priceChange24hPct: pos.priceChange24hPct ?? finalMarketSnapshot?.priceChange24hPct ?? (pos.paramsSnapshot?.priceChange24hPct !== undefined ? parseFloat(pos.paramsSnapshot.priceChange24hPct) : undefined),
        },
        marketSnapshot: finalMarketSnapshot,
        peakPnlPct: pos.peakPnlPct,
        targetTpPrice: pos.targetTpPrice,
        targetTp2Price: pos.targetTp2Price,
        hardSlPrice: pos.hardSlPrice,
        partialTpDone: pos.partialTpDone || false,
        btcTrendStatus: finalBtcSnap,
        fundingRatePct: pos.fundingRatePct ?? pos.paramsSnapshot?.fundingRatePct,
        rsi15m: pos.rsi15m ?? pos.paramsSnapshot?.rsi15m,
        priceChange24hPct: pos.priceChange24hPct ?? finalMarketSnapshot?.priceChange24hPct ?? (pos.paramsSnapshot?.priceChange24hPct !== undefined ? parseFloat(pos.paramsSnapshot.priceChange24hPct) : undefined),
      };

      this.closedTrades.unshift(trade);
      if (this.closedTrades.length > 100) this.closedTrades.pop();
      this.updateAntiMartingaleLadderState();

      pos.status = 'CLOSED';
      this.activePositions.delete(pos.symbol);

      this.auditTradeLifecycle(pos.symbol, 'DB_TRADE_FINALIZED', {
        tradeId: trade.id,
        realizedPnl: trade.realizedPnl,
        exitReason: trade.exitReason,
        status: 'PERSISTED',
      });
      trade.userId = this.userId;
      db.saveTrade(trade).then(() => this.syncTradesFromDb()).catch(() => { });
      this.persistState();

      if (this.userId === 'admin') {
        telegram.notifyTradeClosed(
          trade,
          isPaperTrade ? this.virtualBalance : undefined
        );
      }

      const isSmTrade = pos.strategyType === 'SMART_MONEY' || (!pos.strategyType && (!!pos.smartMoneyFlowStatus || this.config.triggerStrategy === 'SMART_MONEY'));
      let cooldownMinutes: number;

      if (trade.exitReason === 'HARD_STOP_LOSS') {
        cooldownMinutes = this.config.exit.hardStopCooldownMinutes || 60;
      } else if (trade.exitReason === 'EARLY_MOMENTUM_EXIT') {
        cooldownMinutes = this.config.exit.earlyExitCooldownMinutes || 60;
      } else if (trade.exitReason === 'BEP_DEFENSE' || trade.exitReason === 'LADDER_BEP') {
        cooldownMinutes = this.config.exit.bepCooldownMinutes || 15;
      } else if (isSmTrade) {
        cooldownMinutes = this.config.smartMoney?.cooldownMinutes || 30;
      } else if (pos.strategyType === 'MOMENTUM_LONG' || (pos.side === 'LONG' && !isSmTrade && pos.strategyType !== 'WICK_SNIPER_ANTI_MARTINGALE')) {
        cooldownMinutes = this.config.momentumLong?.cooldownMinutes || 15;
      } else {
        cooldownMinutes = this.config.scanner.cooldownMinutes || 10;
      }

      // Proteksi Consecutive Loss: Lipatkan hukuman jika koin yang sama kalah berturut-turut
      if (trade.realizedPnl < 0 || trade.exitReason === 'HARD_STOP_LOSS') {
        const streak = (this.symbolConsecutiveLosses.get(pos.symbol) || 0) + 1;
        this.symbolConsecutiveLosses.set(pos.symbol, streak);
        if (streak >= 2) {
          cooldownMinutes = Math.max(cooldownMinutes * streak, 120);
          logger.log(
            'WARN',
            `🛡️ [CONSECUTIVE LOSS SHIELD] ${pos.symbol} telah ${streak}x loss beruntun! Cooldown diperpanjang menjadi ${cooldownMinutes}m agar tidak terjebak pisau jatuh / revenge trade.`,
            pos.symbol
          );
        }
      } else if (trade.realizedPnl > 0) {
        this.symbolConsecutiveLosses.delete(pos.symbol);
      }
      this.scanner.setCooldown(pos.symbol, cooldownMinutes);
      this.smartMoneyScanner.setCooldown(pos.symbol, cooldownMinutes);
      logger.log(
        'INFO',
        `⏳ [COOLDOWN AKTIF] ${pos.symbol} diistirahatkan selama ${cooldownMinutes} menit (sampai ${new Date(Date.now() + cooldownMinutes * 60000).toLocaleTimeString('id-ID')}).`,
        pos.symbol
      );

      const isProfit = trade.realizedPnl >= 0;
      const reasonLabel =
        trade.exitReason === 'TAKE_PROFIT'
          ? '🎯 Take Profit (Pullback Wick)'
          : trade.exitReason === 'TRAILING_TP'
            ? '📈 Trailing Take Profit'
            : trade.exitReason === 'LADDER_TP'
              ? '🪜 Ladder Take Profit (Tangga Selesai)'
            : trade.exitReason === 'LADDER_BEP'
              ? '🪜 Ladder BEP (Impas Pasca-Ladder TP1)'
            : trade.exitReason === 'BEP_DEFENSE'
              ? '🛡️ BEP Defense (Penyelamatan Modal)'
            : trade.exitReason === 'TOTAL_PROFIT_TARGET'
              ? '🎯 Total Floating Profit Target (Portfolio TP)'
            : trade.exitReason === 'TREND_SHIFT_EXIT'
              ? (isProfit ? '🔄 Trend Shift Exit (Profit Lock)' : '🚨 Cut-Loss Trend Shift (Macro Regime Invalidation)')
            : trade.exitReason === 'HARD_STOP_LOSS'
              ? '🛑 Hard Stop Loss (Cut-Off)'
                  : trade.exitReason === 'EARLY_MOMENTUM_EXIT'
                    ? '⚠️ Early Momentum Exit'
              : trade.exitReason === 'FEE_LOSS_EXIT'
                ? '💸 TP Minus Fee (Biaya > Profit)'
                : trade.exitReason === 'TIME_LIMIT_EXIT'
                  ? '⏰ Batas Waktu Hold'
                  : 'Tutup Manual';

      const durH = Math.floor(durationSeconds / 3600);
      const durM = Math.floor((durationSeconds % 3600) / 60);
      const durS = durationSeconds % 60;
      const durText = `${durH} jam ${durM} menit ${durS} detik`;

      logger.log(
        isProfit ? 'SUCCESS' : 'WARN',
        `🏁 [POSISI DITUTUP] ${pos.symbol} ${pos.side || 'SHORT'} | Aksi: ${reasonLabel} | Entry: $${trade.entryPrice} ➜ Exit: $${trade.exitPrice} | PnL: ${trade.realizedPnl >= 0 ? '+' : ''}$${trade.realizedPnl} USDT (${trade.pnlPct >= 0 ? '+' : ''}${trade.pnlPct}%) | Durasi: ${durText}`,
        pos.symbol
      );

      this.broadcastStatus();
    } finally {
      this.closingSymbols.delete(pos.symbol);
      this.candle1mCache.delete(pos.symbol);
      sharedMarketIndicatorCache.delete(pos.symbol);
    }
  }

  /**
   * Cek apakah candle 1 menit saat ini berwarna MERAH (bearish / harga sedang turun).
   * Menggunakan caching cerdas berbasis openTime candle untuk menghemat kuota REST API.
   */
  private async isCurrent1mCandleBearish(symbol: string, currentPrice: number): Promise<boolean> {
    const now = Date.now();
    let cached = this.candle1mCache.get(symbol);

    // Refresh jika cache belum ada atau candle 1m sudah berganti menit (openTime + 60s <= now)
    if (!cached || now >= cached.openTime + 60_000 || now - cached.fetchedAt > 60_000) {
      try {
        const client = await binanceFutures.getHttpClient();
        const res = await client.get('/fapi/v1/klines', {
          params: { symbol, interval: '1m', limit: 2 },
          timeout: 1000,
        });
        if (Array.isArray(res.data) && res.data.length > 0) {
          const currentCandle = res.data[res.data.length - 1];
          const openTime = currentCandle[0];
          const open = parseFloat(currentCandle[1]);
          cached = { open, openTime, fetchedAt: now };
          this.candle1mCache.set(symbol, cached);
        }
      } catch (e: any) {
        logger.log('WARN', `⚠️ [CANDLE 1M CHECK] Gagal mengambil kline 1m ${symbol}: ${e.message}`, symbol);
      }
    }

    if (!cached || cached.open <= 0) {
      return false;
    }

    // Untuk posisi SHORT: Candle 1m MERAH jika harga saat ini lebih rendah dari harga Open candle berjalan
    return currentPrice < cached.open;
  }

  private shouldDeferHardStopForGrid(pos: ActivePosition): boolean {
    if (pos.strategyType === 'WICK_SNIPER_ANTI_MARTINGALE') {
      return false;
    }
    const exitCfg = this.config.exit;
    if (exitCfg.atrDeferHardStopBeforeLastLayer === false) {
      return false;
    }

    const totalLayers = Math.max(1, pos.layers?.length || 1);
    const requiredLayers = exitCfg.atrMinLayersToProtect && exitCfg.atrMinLayersToProtect > 0
      ? Math.min(exitCfg.atrMinLayersToProtect, totalLayers)
      : totalLayers;

    const filledLayers = pos.layers.filter((layer) => layer.status === 'FILLED').length;
    return filledLayers < requiredLayers;
  }

  private async fetchAtrForSymbol(symbol: string, period: number = 14): Promise<number | undefined> {
    try {
      const client = await binanceFutures.getHttpClient();
      const res = await client.get('/fapi/v1/klines', {
        params: { symbol, interval: '1m', limit: Math.max(200, period + 50) },
        timeout: 2000,
      });

      if (!Array.isArray(res?.data) || res.data.length < period + 1) {
        return undefined;
      }

      const candles: Candle[] = res.data.map((k: any) => ({
        openTime: Number(k[0]),
        open: parseFloat(k[1]),
        high: parseFloat(k[2]),
        low: parseFloat(k[3]),
        close: parseFloat(k[4]),
        volume: parseFloat(k[5]),
        closeTime: Number(k[6]),
        tradesCount: Number(k[8] || 0),
      }));

      return calculateAtr(candles, period);
    } catch {
      return undefined;
    }
  }

  private async applyAtrTargetsToPosition(pos: ActivePosition, entryPriceOverride?: number): Promise<void> {
    if (!this.config.exit.atrDynamicSlTpEnabled || (pos.strategyType && pos.strategyType !== 'WICK_SNIPER' && pos.strategyType !== 'WICK_SNIPER_ANTI_MARTINGALE' && pos.strategyType !== 'EXHAUSTION_SNIPER')) return;

    const entryPrice = entryPriceOverride ?? pos.avgEntryPrice;
    if (!entryPrice || entryPrice <= 0) return;

    const atr = await this.fetchAtrForSymbol(pos.symbol, this.config.exit.atrPeriod ?? 14);
    if (!atr || !(atr > 0)) return;

    const slMult = pos.paramsSnapshot?.isLowVolumeAdjusted ? (pos.paramsSnapshot.lowVolumeSlMultiplier || pos.paramsSnapshot.lowVolumeSlTpMultiplier || 2.0) : 1.0;
    const tpMult = pos.paramsSnapshot?.isLowVolumeAdjusted ? (pos.paramsSnapshot.lowVolumeTpMultiplier || 1.0) : 1.0;
    const atrPct = (atr / entryPrice) * 100;
    const tpPct = Math.max(this.config.exit.takeProfitPct * tpMult, atrPct * (this.config.exit.atrTpMultiplier ?? 2.5) * tpMult);
    const slPct = Math.max(this.config.exit.hardStopLossPct * slMult, atrPct * (this.config.exit.atrSlMultiplier ?? 1.5) * slMult);

    const isLong = pos.side === 'LONG';
    const isAntiMartingale = pos.strategyType === 'WICK_SNIPER_ANTI_MARTINGALE';
    pos.targetTpPrice = isLong ? entryPrice * (1 + tpPct / 100) : entryPrice * (1 - tpPct / 100);
    const tp2Pct = this.config.exit.takeProfit2Pct && this.config.exit.takeProfit2Pct > 0
      ? this.config.exit.takeProfit2Pct * tpMult
      : tpPct * 2;
    pos.targetTp2Price = isAntiMartingale
      ? pos.targetTpPrice
      : (isLong ? entryPrice * (1 + tp2Pct / 100) : entryPrice * (1 - tp2Pct / 100));
    pos.hardSlPrice = isLong ? entryPrice * (1 - slPct / 100) : entryPrice * (1 + slPct / 100);
    if (isAntiMartingale) {
      pos.slDescription = `Anti-Martingale ATR Hard SL (-${slPct.toFixed(2)}% dari Avg Entry $${formatCryptoPrice(entryPrice)})`;
    }

    if (this.shouldDeferHardStopForGrid(pos)) {
      if (pos.layers && pos.layers.length > 1) {
        const lastLayer = pos.layers[pos.layers.length - 1];
        const emergencyBuffer = this.config.exit?.gridEmergencySlBufferPct ?? 2.5;
        pos.hardSlPrice = isLong
          ? parseFloat(binanceFutures.formatPrice(pos.symbol, lastLayer.price * (1 - emergencyBuffer / 100)))
          : parseFloat(binanceFutures.formatPrice(pos.symbol, lastLayer.price * (1 + emergencyBuffer / 100)));
        pos.slDescription = `Grid Emergency SL (${isLong ? '-' : '+'}${emergencyBuffer}% di luar Layer Terakhir #${pos.layers.length - 1} @ $${lastLayer.price})`;
      } else {
        pos.hardSlPrice = Number.POSITIVE_INFINITY;
      }
      logger.log('INFO', `🛡️ [ATR HARD SL DEFERRED] ${pos.symbol}: Posisi belum mencapai layer proteksi minimum, hard SL diatur di luar layer terakhir ($${pos.hardSlPrice}).`, pos.symbol);
    }
  }

  private async evaluateEmaTrend(symbol: string, currentPrice: number): Promise<{ allowed: boolean; reason?: string }> {
    try {
      const client = await binanceFutures.getHttpClient();
      const res = await client.get('/fapi/v1/klines', {
        params: { symbol, interval: '1m', limit: 200 },
        timeout: 2000,
      });

      if (!Array.isArray(res?.data) || res.data.length < 2) {
        return { allowed: true };
      }

      const closes = res.data.map((k: any) => parseFloat(k[4]));
      const fastPeriod = this.config.scanner.emaTrendFastPeriod ?? 9;
      const slowPeriod = this.config.scanner.emaTrendSlowPeriod ?? 21;
      const emaFast = calculateEma(closes, fastPeriod);
      const emaSlow = calculateEma(closes, slowPeriod);

      if (emaFast === undefined || emaSlow === undefined) {
        return { allowed: true };
      }

      const bullishTrend = currentPrice >= emaFast && emaFast >= emaSlow;
      if (bullishTrend) {
        return { allowed: false, reason: `Trend 1m masih bullish (harga ${currentPrice.toFixed(4)} >= EMA${fastPeriod} ${emaFast.toFixed(4)} >= EMA${slowPeriod} ${emaSlow.toFixed(4)})` };
      }

      return { allowed: true };
    } catch {
      return { allowed: true };
    }
  }

  private async calculateTradeQualityScore(symbol: string, alert: SpikeAlert, indicators: any): Promise<{ score: number; pass: boolean; reasons: string[] }> {
    let score = 0;
    const reasons: string[] = [];

    if (indicators?.rsi1m !== undefined) {
      if (indicators.rsi1m < 30 || indicators.rsi1m > 70) {
        score += 20;
        reasons.push(`RSI ${indicators.rsi1m.toFixed(1)} di zona ekstrem`);
      } else {
        score += 8;
        reasons.push(`RSI ${indicators.rsi1m.toFixed(1)} masih masuk zona valid`);
      }
    }

    if (indicators?.volRatio !== undefined) {
      if (indicators.volRatio >= (this.config.scanner.minVolRatio || 1.5)) {
        score += 20;
        reasons.push(`Volume ${indicators.volRatio.toFixed(1)}x`);
      } else {
        score -= 10;
        reasons.push(`Volume ${indicators.volRatio.toFixed(1)}x terlalu tipis`);
      }
    }

    if (indicators?.fundingRatePct !== undefined) {
      if (Math.abs(indicators.fundingRatePct) <= 0.05) {
        score += 15;
        reasons.push(`Funding ${indicators.fundingRatePct.toFixed(3)}% stabil`);
      } else {
        score += 5;
        reasons.push(`Funding ${indicators.fundingRatePct.toFixed(3)}% perlu hati-hati`);
      }
    }

    try {
      const spread = await binanceFutures.getOrderbookSpread(symbol);
      if (spread && spread.spreadPct <= (this.config.scanner.maxSpreadPct ?? 0.25)) {
        score += 15;
        reasons.push(`Spread ${spread.spreadPct.toFixed(2)}% aman`);
      } else {
        score -= 10;
        reasons.push('Spread terlalu lebar');
      }
    } catch {
      score += 5;
      reasons.push('Spread tidak tersedia, tetap lanjutkan dengan hati-hati');
    }

    if (alert.surgePct >= (this.config.scanner.spikeMinPercent || 2)) {
      score += 15;
      reasons.push(`Surge +${alert.surgePct.toFixed(2)}%`);
    }

    const threshold = this.config.scanner.tradeQualityThreshold ?? 60;
    return { score, pass: score >= threshold, reasons };
  }

  /**
   * Mengambil indikator pasar real-time (RSI 14 periode 1m, volume 1m USDT, rasio volume, dan funding rate).
   * Dilengkapi single-flight request deduplication & shared cache (8 detik) agar sinkron antar Admin & RND serta hemat kuota API.
   * Menggunakan limit 25 klines sesuai sensitivitas parameter bot.
   */
  public async fetchMarketIndicators(symbol: string, livePrice?: number, bypassCache: boolean = false): Promise<CachedMarketIndicators> {
    const now = Date.now();

    // 1. Bersihkan cache lama jika memori map melebihi 200 simbol
    if (sharedMarketIndicatorCache.size > 200) {
      const pruneCutoff = now - 30_000;
      for (const [k, v] of sharedMarketIndicatorCache.entries()) {
        if (v.timestamp < pruneCutoff) sharedMarketIndicatorCache.delete(k);
      }
    }

    // 2. Ambil dari shared cache jika masih berlaku (TTL 8 detik), kecuali bypassCache = true
    if (!bypassCache) {
      const cached = sharedMarketIndicatorCache.get(symbol);
      if (cached && now - cached.timestamp < 8000) {
        if (cached.data.candle1m) {
          this.candle1mCache.set(symbol, cached.data.candle1m);
        }
        return cached.data;
      }

      // 3. Single-flight: Jika request ke Binance untuk simbol ini sedang berjalan (in-flight),
      // tunggu request yang sama agar nilai RSI & Volume antar-profil 100% identik dan kuota API hemat.
      const inFlight = sharedMarketIndicatorInFlight.get(symbol);
      if (inFlight) {
        const data = await inFlight;
        if (data.candle1m) {
          this.candle1mCache.set(symbol, data.candle1m);
        }
        return data;
      }
    }

    const fetchPromise = (async (): Promise<CachedMarketIndicators> => {
      let rsi1m: number | undefined;
      let vol1mUsdt: number | undefined;
      let avgVol1mUsdt: number | undefined;
      let volRatio: number | undefined;
      let fundingRatePct: number | undefined;
      let openInterestUsdt: number | undefined;
      let candle1m: { open: number; openTime: number; fetchedAt: number } | undefined;

      try {
        const client = await binanceFutures.getHttpClient();
        const klinePromise = client.get('/fapi/v1/klines', {
          params: { symbol, interval: '1m', limit: 25 },
          timeout: 2500,
        });
        const fundingPromise = client.get('/fapi/v1/premiumIndex', {
          params: { symbol },
          timeout: 2000,
        }).catch(() => null);
        const oiPromise = client.get('/fapi/v1/openInterest', {
          params: { symbol },
          timeout: 2000,
        }).catch(() => null);

        const [klineRes, fundingRes, oiRes] = await Promise.all([klinePromise, fundingPromise, oiPromise]);

        let closes: number[] = [];
        let peakPrice = 0;
        if (klineRes && Array.isArray(klineRes.data) && klineRes.data.length >= 15) {
          const klines = klineRes.data;
          closes = klines.map((k: any) => parseFloat(k[4]));

          // Live Price Anchoring: Pastikan candle berjalan (live unclosed bar) menggunakan harga puncak
          // lonjakan WebSocket terkini, mengeliminasi lag propagasi cluster REST API Binance (50-200ms)
          peakPrice = Math.max(
            livePrice || 0,
            this.scanner?.getCurrentPrice(symbol) || 0,
            closes[closes.length - 1] || 0
          );
          if (peakPrice > 0 && closes.length > 0) {
            closes[closes.length - 1] = peakPrice;
          }

          rsi1m = calculateRsi(closes, 14);

          const currentCandle = klines[klines.length - 1];
          vol1mUsdt = Math.round(parseFloat(currentCandle[7] || '0'));

          const prevCandles = klines.slice(0, -1);
          if (prevCandles.length > 0) {
            const totalVol = prevCandles.reduce((acc: number, k: any) => acc + parseFloat(k[7] || '0'), 0);
            avgVol1mUsdt = Math.round(totalVol / prevCandles.length);
            if (avgVol1mUsdt > 0 && vol1mUsdt >= 0) {
              // Candle berjalan (unclosed) terakumulasi dari awal menit; tanpa
              // normalisasi, volRatio ~ detik/60 x vol sebenarnya (mis. spike
              // di detik ke-6 selalu terbaca 0.1x padahal volume sedang meledak).
              const elapsedMs = Date.now() - (currentCandle[0] as number);
              const normVol = elapsedMs > 2000 && elapsedMs < 60000
                ? vol1mUsdt * (60000 / elapsedMs)
                : vol1mUsdt;
              volRatio = Math.round((normVol / avgVol1mUsdt) * 10) / 10;
            }
          }

          const openTime = currentCandle[0];
          const open = parseFloat(currentCandle[1]);
          candle1m = { open, openTime, fetchedAt: Date.now() };
        }

        if (fundingRes && fundingRes.data && fundingRes.data.lastFundingRate) {
          const fr = parseFloat(fundingRes.data.lastFundingRate);
          if (!isNaN(fr)) {
            fundingRatePct = Math.round(fr * 10000) / 100;
          }
        }

        if (oiRes && oiRes.data && oiRes.data.openInterest) {
          const oiQty = parseFloat(oiRes.data.openInterest);
          const currentP = peakPrice || this.scanner?.getCurrentPrice(symbol) || (closes && closes.length > 0 ? closes[closes.length - 1] : 0);
          if (!isNaN(oiQty) && currentP > 0) {
            openInterestUsdt = Math.round(oiQty * currentP);
          }
        }
      } catch {
        // Abaikan error non-kritis
      }

      const data: CachedMarketIndicators = { rsi1m, vol1mUsdt, avgVol1mUsdt, volRatio, fundingRatePct, openInterestUsdt, candle1m };
      if (rsi1m !== undefined) {
        sharedMarketIndicatorCache.set(symbol, { timestamp: Date.now(), data });
      }
      return data;
    })();

    sharedMarketIndicatorInFlight.set(symbol, fetchPromise);
    try {
      const data = await fetchPromise;
      if (data.candle1m) {
        this.candle1mCache.set(symbol, data.candle1m);
      }
      return data;
    } finally {
      sharedMarketIndicatorInFlight.delete(symbol);
    }
  }

  /**
   * Memperkaya ActivePosition dengan snapshot kondisi pasar saat Entry secara asinkron tanpa menunda order eksekusi
   */
  private async enrichMarketSnapshot(pos: ActivePosition, surgePct: number, lookbackSeconds: number) {
    try {
      let indicators = await this.fetchMarketIndicators(pos.symbol, pos.avgEntryPrice);
      // Jika klines Binance sempat timeout saat lonjakan kencang, coba ulang sekali lagi
      if (indicators.rsi1m === undefined) {
        await new Promise((r) => setTimeout(r, 800));
        indicators = await this.fetchMarketIndicators(pos.symbol, pos.avgEntryPrice);
      }
      const tickerStats = this.scanner.getTickerStats(pos.symbol);

      const snapshot: MarketSnapshot = {
        rsi1m: indicators.rsi1m,
        vol1mUsdt: indicators.vol1mUsdt,
        avgVol1mUsdt: indicators.avgVol1mUsdt,
        volRatio: indicators.volRatio,
        vol24hUsdt: tickerStats?.vol24hUsdt,
        priceChange24hPct: tickerStats?.change24hPct,
        high24h: tickerStats?.high24h,
        low24h: tickerStats?.low24h,
        surgePct: surgePct,
        lookbackSeconds: lookbackSeconds,
        fundingRatePct: indicators.fundingRatePct,
        openInterestUsdt: indicators.openInterestUsdt,
        capturedAt: Date.now(),
      };

      pos.marketSnapshot = snapshot;

      if (pos.layers && pos.layers[0]) {
        pos.layers[0].rsi = indicators.rsi1m;
        pos.layers[0].marketVolume1mUsdt = indicators.vol1mUsdt;
        if (tickerStats?.vol24hUsdt) {
          pos.layers[0].vol24hUsdt = tickerStats.vol24hUsdt;
        }
      }

      if (pos.paramsSnapshot) {
        pos.paramsSnapshot.marketSnapshot = snapshot;
        if (tickerStats?.change24hPct !== undefined) {
          pos.paramsSnapshot.priceChange24hPct = tickerStats.change24hPct;
        }
      }
      if (tickerStats?.change24hPct !== undefined) {
        pos.priceChange24hPct = tickerStats.change24hPct;
      }

      // Sinkronkan ke UI realtime dan simpan status ke persistence DB
      this.broadcastStatus();
      this.persistState();
    } catch {}
  }

  /**
   * Memperkaya Layer Grid dengan data pasar saat terisi (Vol 24h USDT, RSI & Volume 1m)
   */
  private async enrichLayerMarketData(symbol: string, layer: GridLayer) {
    try {
      const tickerStats = this.scanner.getTickerStats(symbol);
      if (tickerStats?.vol24hUsdt) {
        layer.vol24hUsdt = tickerStats.vol24hUsdt;
      }

      const indicators = await this.fetchMarketIndicators(symbol, layer.price);
      if (indicators.rsi1m !== undefined) layer.rsi = indicators.rsi1m;
      if (indicators.vol1mUsdt !== undefined) layer.marketVolume1mUsdt = indicators.vol1mUsdt;

      // Backfill ke pos.marketSnapshot jika Layer 0 sebelumnya sempat kehilangan RSI 1m akibat lag Binance
      const activePos = this.activePositions.get(symbol);
      if (activePos && indicators.rsi1m !== undefined) {
        let updated = false;
        if (!activePos.marketSnapshot) {
          activePos.marketSnapshot = {
            rsi1m: indicators.rsi1m,
            vol1mUsdt: indicators.vol1mUsdt,
            avgVol1mUsdt: indicators.avgVol1mUsdt,
            volRatio: indicators.volRatio,
            vol24hUsdt: tickerStats?.vol24hUsdt,
            priceChange24hPct: tickerStats?.change24hPct,
            high24h: tickerStats?.high24h,
            low24h: tickerStats?.low24h,
            fundingRatePct: indicators.fundingRatePct,
            openInterestUsdt: indicators.openInterestUsdt,
            capturedAt: Date.now(),
          };
          updated = true;
        } else if (activePos.marketSnapshot.rsi1m === undefined) {
          activePos.marketSnapshot.rsi1m = indicators.rsi1m;
          if (activePos.marketSnapshot.vol1mUsdt === undefined) activePos.marketSnapshot.vol1mUsdt = indicators.vol1mUsdt;
          if (activePos.marketSnapshot.volRatio === undefined) activePos.marketSnapshot.volRatio = indicators.volRatio;
          updated = true;
        }

        if (activePos.layers && activePos.layers[0] && activePos.layers[0].rsi === undefined) {
          activePos.layers[0].rsi = indicators.rsi1m;
          updated = true;
        }
        if (activePos.paramsSnapshot && activePos.paramsSnapshot.marketSnapshot) {
          activePos.paramsSnapshot.marketSnapshot.rsi1m = activePos.marketSnapshot.rsi1m;
          updated = true;
        }

        if (updated) {
          this.broadcastStatus();
          this.persistState();
        }
      }

      // Ambil status tren EMA koin saat layer terisi
      const smCfg = this.config.smartMoney;
      const emaTf = smCfg?.emaTimeframe || '15m';
      const emaPeriod = smCfg?.emaPeriod || 50;
      const emaVal = await binanceFutures.getSymbolEma(symbol, emaTf, emaPeriod);
      if (emaVal !== undefined && emaVal > 0) {
        layer.ema = emaVal;
        layer.emaRelation = layer.price >= emaVal ? 'ABOVE' : 'BELOW';
        const diffPct = Math.abs(((layer.price - emaVal) / emaVal) * 100).toFixed(2);
        const posDesc = layer.price >= emaVal ? 'Diatas' : 'Dibawah';
        layer.emaDesc = `${posDesc} EMA ${emaPeriod} ${emaTf} (${formatCryptoPrice(emaVal)} | ${layer.price >= emaVal ? '+' : '-'}${diffPct}%)`;
      }
    } catch {}
  }

  /**
   * Pengecekan batas waktu hold maksimal (Time-limit exit)
   * Dilengkapi fitur perpanjangan dinamis saat candle 1m sedang merah (bearish)
   */
  private async checkTimeLimitsAndTrailing() {
    const maxHoldMs = (this.config.exit.maxHoldMinutes || 10) * 60 * 1000;
    const now = Date.now();
    const extendEnabled = this.config.exit.extendHoldOnRedCandleEnabled ?? true;
    const extendSec = this.config.exit.extendHoldSeconds || 30;
    const maxExtensions = this.config.exit.maxHoldExtensions || 6;

    for (const pos of this.activePositions.values()) {
      if (pos.status !== 'SNIPING') continue;
      // Evaluasi batas waktu hold untuk SMART_MONEY (Mencegah funding fee drain)
      if (pos.strategyType === 'SMART_MONEY') {
        const maxHoldHours = Number(pos.paramsSnapshot?.maxHoldHours ?? this.config.smartMoney?.maxHoldHours ?? 8);
        if (maxHoldHours > 0) {
          const maxHoldMs = maxHoldHours * 3600 * 1000;
          const deadline = pos.openedAt + maxHoldMs;
          pos.holdDeadlineAt = deadline;
          pos.holdRemainingSeconds = Math.max(0, Math.ceil((deadline - now) / 1000));
          if (now >= deadline) {
            const holdHoursStr = ((now - pos.openedAt) / 3600000).toFixed(1);
            logger.log(
              'WARN',
              `⏰ [SMART MONEY TIMEOUT] ${pos.symbol} telah ditahan selama ${holdHoursStr} jam (Batas maks: ${maxHoldHours} jam). Menutup posisi untuk menghindari potongan funding fee...`,
              pos.symbol
            );
            this.closePosition(pos, 'TIME_LIMIT_EXIT', pos.currentPrice);
          }
        }
        continue;
      }

      const totalAllowedMs = maxHoldMs + (pos.extendedHoldMs || 0);
      const holdDeadlineAt = pos.openedAt + totalAllowedMs;
      const holdRemainingMs = Math.max(0, holdDeadlineAt - now);
      pos.holdDeadlineAt = holdDeadlineAt;
      pos.holdRemainingSeconds = Math.ceil(holdRemainingMs / 1000);

      // Lepas antrean Layer #1+ LIVE setelah masa delay awal (minLayerFillDelaySeconds) berakhir
      if (
        this.config.tradingMode === 'LIVE' &&
        pos.strategyType !== 'WICK_SNIPER_ANTI_MARTINGALE' &&
        pos.strategyType !== 'MOMENTUM_LONG' &&
        pos.layers?.some((l) => l.layerIndex > 0 && l.status === 'PENDING' && !l.orderId)
      ) {
        const layerDelayMs = Math.max(0, (this.config.grid?.minLayerFillDelaySeconds ?? 0) * 1000);
        if (layerDelayMs === 0 || now - pos.openedAt >= layerDelayMs) {
          void this.deployNextGridLayerInQueue(pos);
        }
      }

      // Evaluasi perpanjangan jika sisa waktu <= extendSec (misal 30 detik) dan limit perpanjangan belum habis
      const isLongPos = pos.side === 'LONG';
      if (extendEnabled && pos.holdRemainingSeconds <= extendSec && (pos.extensionCount || 0) < maxExtensions) {
        // Guard rolling window: hanya evaluasi 1 kali per siklus perpanjangan
        const minGapMs = Math.max(10_000, (extendSec - 5) * 1000);
        if (!pos.lastExtensionAt || now - pos.lastExtensionAt >= minGapMs) {
          const isBearish = await this.isCurrent1mCandleBearish(pos.symbol, pos.currentPrice);
          pos.candle1mStatus = isBearish ? 'RED' : 'GREEN';
          const isFavorableCandle = isLongPos ? !isBearish : isBearish;

          if (isFavorableCandle) {
            pos.extendedHoldMs = (pos.extendedHoldMs || 0) + extendSec * 1000;
            pos.extensionCount = (pos.extensionCount || 0) + 1;
            pos.lastExtensionAt = now;

            const updatedTotalAllowed = maxHoldMs + pos.extendedHoldMs;
            pos.holdDeadlineAt = pos.openedAt + updatedTotalAllowed;
            pos.holdRemainingSeconds = Math.ceil(Math.max(0, pos.holdDeadlineAt - now) / 1000);

            logger.log(
              'INFO',
              `⏳ [HOLD EXTENDED] ${pos.symbol}: Candle 1m ${pos.candle1mStatus === 'RED' ? 'MERAH' : 'HIJAU'} (Harga $${formatCryptoPrice(pos.currentPrice)} searah ${pos.side}). Menambah waktu hold +${extendSec}s (Perpanjangan ke-${pos.extensionCount}/${maxExtensions}). Sisa waktu baru: ${pos.holdRemainingSeconds}s`,
              pos.symbol
            );
          }
        }
      }

      // Tentukan status holdAction untuk visualisasi dashboard
      const isInLossZone = isLongPos ? pos.currentPrice <= pos.avgEntryPrice : pos.currentPrice >= pos.avgEntryPrice;
      const favStatus = isLongPos ? 'GREEN' : 'RED';
      if (pos.extensionCount && pos.extensionCount > 0) {
        pos.holdAction = pos.candle1mStatus === favStatus ? 'WATCH' : (isInLossZone ? 'CLOSE_NOW' : 'WATCH');
      } else {
        pos.holdAction = isInLossZone ? 'CLOSE_NOW' : 'WATCH';
      }

      // Jika waktu benar-benar telah habis
      if (now - pos.openedAt >= totalAllowedMs) {
        const extraNote = pos.extensionCount ? ` (setelah ${pos.extensionCount}x perpanjangan)` : '';
        logger.log(
          'WARN',
          `⏰ [TIME LIMIT] ${pos.symbol} telah ditahan lebih dari ${this.config.exit.maxHoldMinutes} menit${extraNote}. Menutup posisi secara paksa...`,
          pos.symbol
        );
        this.closePosition(pos, 'TIME_LIMIT_EXIT', pos.currentPrice);
      }
    }
  }

  /**
   * Rekonsiliasi berkala posisi live dengan Binance matching engine
   */
  private async syncLivePositions() {
    if (this.config.tradingMode !== 'LIVE') return;

    try {
      const syncStartAt = Date.now();
      const allLivePositions = await binanceFutures.getAllOpenPositions();

      // 1. Rekonsiliasi posisi aktif yang ada di memori bot
      for (const [symbol, pos] of this.activePositions.entries()) {
        try {
          const realPos = allLivePositions.find((p) => {
            if (p.symbol !== symbol) return false;
            if (p.positionSide === 'LONG' || p.positionSide === 'SHORT') {
              return p.positionSide === pos.side;
            }
            return true;
          }) || allLivePositions.find((p) => p.symbol === symbol);

          // Jika posisi sudah 0 / tidak ditemukan di Binance dan posisi bot sudah berjalan > 5 detik:
          // artinya posisi sudah tertutup otomatis di Binance (Limit Take Profit terisi oleh matching engine)
          if ((!realPos || Math.abs(realPos.positionAmt) === 0) && Date.now() - pos.openedAt > 5000 && pos.status === 'SNIPING') {
            let verifiedPos: any = realPos;
            if (!verifiedPos) {
              try {
                verifiedPos = await binanceFutures.getOpenPosition(symbol);
              } catch { }
            }
            if (!verifiedPos || Math.abs(verifiedPos.positionAmt) === 0) {
              let detectedReason: ClosedTrade['exitReason'] = 'TAKE_PROFIT';
              let detectedClosePrice = pos.targetTpPrice || pos.currentPrice;
              try {
                const isLong = pos.side === 'LONG';
                const closingSide: 'BUY' | 'SELL' = isLong ? 'SELL' : 'BUY';
                const trades = await binanceFutures.getUserTrades(symbol, 5);
                const latestClose = trades.find((t: any) => t.side === closingSide);
                if (latestClose) {
                  const bPrice = parseFloat(latestClose.price || '0');
                  const bPnl = parseFloat(latestClose.realizedPnl || '0');
                  if (bPrice > 0) detectedClosePrice = bPrice;
                  if (bPnl < 0) {
                    detectedReason = 'HARD_STOP_LOSS';
                  } else if (pos.isBepDefenseActive || pos.isAutoBepDone) {
                    detectedReason = (pos.ladderStepIndex || 0) > 0 ? 'LADDER_BEP' : 'BEP_DEFENSE';
                  } else if (
                    (pos.tpOrderId && String(latestClose.orderId) === String(pos.tpOrderId)) ||
                    (pos.tp2OrderId && String(latestClose.orderId) === String(pos.tp2OrderId)) ||
                    (pos.lastTpOrderId && String(latestClose.orderId) === String(pos.lastTpOrderId))
                  ) {
                    detectedReason = 'TAKE_PROFIT';
                  } else if (pos.trailingTpActive) {
                    detectedReason = 'TRAILING_TP';
                  }
                }
              } catch {}
              logger.log('SUCCESS', `🎯 [REKONSILIASI LIVE] Posisi ${symbol} telah tertutup di Binance! Menyinkronkan eksekusi riil...`, symbol);
              await this.closePosition(pos, detectedReason, detectedClosePrice);
              continue;
            }
          }

          // Sinkronisasi kuantitas & avg entry price jika ada layer tambahan atau TP1 terisi di Binance
          if (realPos && Math.abs(realPos.positionAmt) > 0) {
            const isLiveLong = realPos.positionSide === 'LONG' || (realPos.positionSide === 'BOTH' && realPos.positionAmt > 0);
            const isLiveShort = realPos.positionSide === 'SHORT' || (realPos.positionSide === 'BOTH' && realPos.positionAmt < 0);
            if (isLiveLong && pos.side === 'SHORT') {
              logger.log(
                'ERROR',
                `🚨 [ANOMALI ARAH POSISI] ${symbol}: Di Binance terdeteksi posisi LONG (${realPos.positionAmt}), sedangkan bot memegang SHORT. Menolak sinkronisasi grid/TP agar tidak merusak posisi!`,
                symbol
              );
              continue;
            }
            if (isLiveShort && pos.side === 'LONG') {
              logger.log(
                'ERROR',
                `🚨 [ANOMALI ARAH POSISI] ${symbol}: Di Binance terdeteksi posisi SHORT (${realPos.positionAmt}), sedangkan bot memegang LONG. Menolak sinkronisasi grid/TP agar tidak merusak posisi!`,
                symbol
              );
              continue;
            }

            const liveQty = Math.abs(realPos.positionAmt);
            const recentlyPyramided = (this.lastPyramidingAt.get(symbol) || 0) >= syncStartAt - 2000;
            const recentlyOpened = Date.now() - pos.openedAt < 3000;
            if (!this.pyramidingSymbols.has(symbol) && !recentlyPyramided && !recentlyOpened && (Math.abs(pos.totalQty - liveQty) > 1e-6 || Math.abs(pos.avgEntryPrice - realPos.entryPrice) > 1e-6)) {
              const oldQty = pos.totalQty;
              if (pos.strategyType !== 'SMART_MONEY' && pos.strategyType !== 'WICK_SNIPER_ANTI_MARTINGALE' && this.config.exit.partialTpEnabled && !pos.partialTpDone && liveQty < oldQty) {
                // TP1 terisi di Binance oleh matching engine (100% MAKER)!
                await this.handleLivePartialTpHit(pos, realPos);
              } else {
                pos.totalQty = liveQty;
                if (realPos.entryPrice > 0) {
                  pos.avgEntryPrice = realPos.entryPrice;
                  if (realPos.breakEvenPrice && realPos.breakEvenPrice > 0) {
                    pos.breakEvenPrice = realPos.breakEvenPrice;
                  }
                  const exitCfg = this.config.exit;
                  const tpCalc = this.calculatePositionTpPrices(pos);
                  pos.targetTpPrice = tpCalc.targetTpPrice;
                  pos.targetTp2Price = tpCalc.targetTp2Price;
                  if (tpCalc.isBepActive && !pos.isBepDefenseActive) {
                    pos.isBepDefenseActive = true;
                    pos.bepDefenseReason = tpCalc.bepReason;
                    logger.log(
                      'WARN',
                      `🛡️ [BEP DEFENSE DIAKTIFKAN] ${pos.symbol}: ${tpCalc.bepReason}. Target TP dipindahkan ke BEP ($${pos.targetTpPrice.toFixed(6)}) demi mengamankan modal dari monster pump!`,
                      pos.symbol
                    );
                  } else if (!tpCalc.isBepActive) {
                    pos.isBepDefenseActive = false;
                  }
                  this.recalculatePositionSl(pos);

      // Sinkronkan trigger Auto-BEP Smart Money dengan harga rata-rata baru
      if (pos.strategyType === 'SMART_MONEY' && !pos.isAutoBepDone && this.config.smartMoney?.autoBepEnabled !== false) {
        const smCfg = this.config.smartMoney;
        const isShort = pos.side === 'SHORT';
        const atrDynamic = smCfg?.atrDynamicSlTpEnabled !== false && (pos.atr || 0) > 0;
        const atrVal = pos.atr || 0;
        const tpMult = pos.paramsSnapshot?.isLowVolumeAdjusted ? (pos.paramsSnapshot.lowVolumeTpMultiplier || 1.0) : 1.0;
        if (atrDynamic) {
          const bepMult = (smCfg?.atrBepTriggerMultiplier ?? 0.6) * tpMult;
          const bepDist = atrVal * bepMult;
          pos.bepTriggerPrice = parseFloat(binanceFutures.formatPrice(
            pos.symbol,
            isShort ? pos.avgEntryPrice - bepDist : pos.avgEntryPrice + bepDist
          ));
        } else {
          const fallbackTpPct = smCfg?.takeProfitPct || 1.5;
          const triggerPct = (fallbackTpPct * 0.4) / 100;
          pos.bepTriggerPrice = parseFloat(binanceFutures.formatPrice(
            pos.symbol,
            isShort ? pos.avgEntryPrice * (1 - triggerPct) : pos.avgEntryPrice * (1 + triggerPct)
          ));
        }
      }
                  pos.totalMarginUsed = (pos.totalQty * pos.avgEntryPrice) / pos.leverage;

                  // Tandai layer yang terisi secara riil di Binance
                  let accum = 0;
                  for (const layer of pos.layers) {
                    if (layer.status === 'CANCELLED') continue;
                    accum += layer.qty;
                    if (accum <= liveQty + 1e-4 && layer.status === 'PENDING') {
                      layer.status = 'FILLED';
                      layer.filledAt = Date.now();
                      layer.volumeUsdt = layer.volumeUsdt || parseFloat((layer.qty * layer.price).toFixed(2));
                      this.enrichLayerMarketData(pos.symbol, layer).catch(() => {});
                      logger.log(
                        'SNIPER',
                        `🕸️ [LAYER TERISI RIIL BINANCE] ${symbol} Layer #${layer.layerIndex} terisi di Binance! Total Qty: ${liveQty} @ Avg $${pos.avgEntryPrice.toFixed(6)}`,
                        symbol
                      );
                      // Update trailing SL when layer fills
                      this.updateTrailingSL(pos);
                    }
                  }

                  // Perbarui Limit Take Profit order di Binance jika kuantitas bertambah
                  if (liveQty > oldQty) {
                    pos.trailingTpActive = false;
                    pos.trailingRunnerPrice = undefined;
                    pos.peakPnlPct = 0;
                    pos.highestPrice = pos.currentPrice || pos.avgEntryPrice;
                    pos.lowestPrice = pos.currentPrice || pos.avgEntryPrice;
                    await this.syncLiveTakeProfitOrder(pos);
                    await this.deployNextGridLayerInQueue(pos);
                  }
                }
              }
            }
          }

          // Pastikan posisi aktif SELALU memiliki order Limit Take Profit di Binance jika bukan mode trailing
          if (realPos && Math.abs(realPos.positionAmt) > 0 && pos.status === 'SNIPING' && !this.syncingTpSymbols.has(symbol) && !this.closingSymbols.has(symbol)) {
            try {
              // Best practice: Jangan pasang order Limit TP kaku jika Trailing Runner sedang aktif
              const isTrailingRunnerActive = pos.strategyType === 'SMART_MONEY'
                ? (pos.trailingTpActive || (this.config.smartMoney?.trailingTpEnabled !== false))
                : (pos.trailingTpActive || (this.config.exit.trailingTpEnabled && (pos.strategyType === 'WICK_SNIPER_ANTI_MARTINGALE' || pos.partialTpDone || !this.config.exit.partialTpEnabled)));
              if (!isTrailingRunnerActive) {
                const isLong = pos.side === 'LONG';
                const tpSide: 'BUY' | 'SELL' = isLong ? 'SELL' : 'BUY';
                const openOrders = await binanceFutures.getOpenOrders(symbol);
                const hasTpOrder = openOrders.some((o: any) => o.side === tpSide);
                if (!hasTpOrder && pos.status === 'SNIPING' && !this.closingSymbols.has(symbol)) {
                  const now = Date.now();
                  if (!pos.lastTpAttempt || now - pos.lastTpAttempt >= 10000) {
                    pos.lastTpAttempt = now;
                    logger.log('WARN', `⚠️ [TP HILANG] ${symbol}: Tidak ada order Take Profit aktif di Binance. Memasang Limit TP baru...`, symbol);
                    await this.syncLiveTakeProfitOrder(pos);
                  }
                }
              }
            } catch { }
          }
        } catch (posErr: any) {
          console.warn(`[syncLivePositions] Gagal sinkron ${symbol}:`, posErr.message);
        }
      }

      // 2. ADOPSI POSISI YATIM (Orphan Positions):
      // Jika ada posisi aktif di Binance (seperti AMCUSDT atau IRENUSDT) yang belum ada di memori bot,
      // pulihkan kembali ke activePositions dan pasangkan Limit Take Profit agar tidak "Open Orders: 0"!
      for (const livePos of allLivePositions) {
        if (
          !this.activePositions.has(livePos.symbol) &&
          !this.deployingSymbols.has(livePos.symbol) &&
          Math.abs(livePos.positionAmt) > 0
        ) {
          const isLiveLong = livePos.positionSide === 'LONG' || (livePos.positionSide === 'BOTH' && livePos.positionAmt > 0);
          const allowLong = this.config.triggerStrategy === 'SMART_MONEY' || this.config.triggerStrategy === 'HYBRID' || this.config.triggerStrategy === 'WICK_SNIPER_ANTI_MARTINGALE' || !!this.config.smartMoney?.enabled;
          if (isLiveLong && !allowLong) {
            // Wick Sniper murni bot SHORT spike reversal. Jangan mengadopsi posisi LONG di Binance jika mode Paus/Anti-Martingale tidak aktif!
            continue;
          }

          logger.log(
            'WARN',
            `🔄 [RE-ADOPSI POSISI] Menemukan posisi aktif ${livePos.symbol} di Binance (${isLiveLong ? 'LONG' : 'SHORT'} | Qty: ${Math.abs(livePos.positionAmt)}, Entry: $${livePos.entryPrice}). Memulihkan ke radar bot & memasang proteksi TP...`,
            livePos.symbol
          );

          const exitCfg = this.config.exit;
          const smCfg = this.config.smartMoney;
          const leverage = livePos.leverage || this.config.leverage || 10;
          const totalQty = Math.abs(livePos.positionAmt);
          const entryPrice = livePos.entryPrice;
          const isAntiM = this.config.triggerStrategy === 'WICK_SNIPER_ANTI_MARTINGALE' && isLiveLong;
          const isSm = !isAntiM && (this.config.triggerStrategy === 'SMART_MONEY' || isLiveLong);
          const tpPct = isSm ? (smCfg?.takeProfitPct || 1.5) : exitCfg.takeProfitPct;
          const slPct = isSm ? (smCfg?.stopLossPct || 1.2) : exitCfg.hardStopLossPct;
          const targetTpPrice = isLiveLong
            ? entryPrice * (1 + tpPct / 100)
            : entryPrice * (1 - tpPct / 100);
          const hardSlPrice = isLiveLong
            ? entryPrice * (1 - slPct / 100)
            : entryPrice * (1 + slPct / 100);

          const adoptedPos: ActivePosition = {
            id: `adopt_${livePos.symbol}_${Date.now()}`,
            symbol: livePos.symbol,
            side: isLiveLong ? 'LONG' : 'SHORT',
            strategyType: isAntiM ? 'WICK_SNIPER_ANTI_MARTINGALE' : isSm ? 'SMART_MONEY' : 'WICK_SNIPER',
            leverage,
            totalQty,
            avgEntryPrice: entryPrice,
            currentPrice: entryPrice,
            highestPrice: entryPrice,
            lowestPrice: entryPrice,
            unrealizedPnl: livePos.unRealizedProfit || 0,
            pnlPct: 0,
            peakPnlPct: 0,
            totalMarginUsed: (totalQty * entryPrice) / leverage,
            layers: [
              {
                layerIndex: 0,
                price: entryPrice,
                qty: totalQty,
                marginUsdt: (totalQty * entryPrice) / leverage,
                status: 'FILLED',
                filledAt: Date.now(),
              },
            ],
            openedAt: Date.now(),
            targetTpPrice,
            hardSlPrice,
            status: 'SNIPING',
            entryReason: isSm ? 'Posisi Binance Live Diadopsi Otomatis' : isAntiM ? 'Posisi Anti-Martingale LIVE Diadopsi' : undefined,
            entryTrend: (this.getBtcTrendStatus()?.trend || 'SIDEWAYS'),
            entryBtcPrice: this.getBtcTrendStatus()?.btcPrice,
            btcTrendStatus: this.snapshotBtcTrend(),
            priceChange24hPct: this.scanner.getTickerStats(livePos.symbol)?.change24hPct,
            paramsSnapshot: {
              ...this.captureParamsSnapshot(),
              strategy: isAntiM ? 'WICK_SNIPER_ANTI_MARTINGALE' : isSm ? 'SMART_MONEY' : 'WICK_SNIPER',
              priceChange24hPct: this.scanner.getTickerStats(livePos.symbol)?.change24hPct,
              ...(isSm ? { entryReason: 'Posisi Binance Live Diadopsi Otomatis', signalReason: 'Posisi Binance Live Diadopsi Otomatis' } : isAntiM ? { entryReason: 'Posisi Anti-Martingale LIVE Diadopsi' } : {}),
            },
            marketSnapshot: {
              vol24hUsdt: this.scanner.getTickerStats(livePos.symbol)?.vol24hUsdt,
              priceChange24hPct: this.scanner.getTickerStats(livePos.symbol)?.change24hPct,
              high24h: this.scanner.getTickerStats(livePos.symbol)?.high24h,
              low24h: this.scanner.getTickerStats(livePos.symbol)?.low24h,
              capturedAt: Date.now(),
            },
          };

          if (this.config.exit.atrDynamicSlTpEnabled) {
            await this.applyAtrTargetsToPosition(adoptedPos, entryPrice);
          }

          this.activePositions.set(livePos.symbol, adoptedPos);
          // Langsung pasangkan Limit Take Profit di Binance agar ada open order
          this.syncLiveTakeProfitOrder(adoptedPos).catch(() => { });
          this.broadcastStatus();
          this.persistState();
        }
      }
      this.evaluatePortfolioTakeProfit().catch(() => { });
    } catch (err: any) {
      console.error('Gagal syncLivePositions:', err.message);
    }
  }

  public getHistoricalTrades(limit: number = 50): ClosedTrade[] {
    return this.closedTrades.slice(0, limit);
  }

  public verifyPassword(password: string): boolean {
    const configured = this.config.security?.password || 'admin123';
    return String(password).trim() === configured;
  }

  public async changePassword(newPassword: string): Promise<boolean> {
    const cleaned = String(newPassword || '').trim();
    if (cleaned.length < 12) {
      throw new Error('Password baru minimal 12 karakter');
    }
    await this.saveConfig({
      security: {
        password: cleaned,
      },
    });
    logger.log('SUCCESS', '🔐 Password dashboard berhasil diperbarui.');
    return true;
  }

  private lastLoggedBalanceError: string = '';

  public async syncLiveBalance() {
    if (this.config.tradingMode !== 'LIVE') {
      return;
    }
    if (!this.config.apiKey || !this.config.apiSecret) {
      if (this.lastLoggedBalanceError !== 'NO_KEYS') {
        logger.log('WARN', '⚠️ [SINKRONISASI SALDO] API Key & Secret Binance belum diisi di Pengaturan.');
        this.lastLoggedBalanceError = 'NO_KEYS';
      }
      return;
    }
    try {
      binanceFutures.configure(this.config.apiKey, this.config.apiSecret, this.config.isTestnet);
      const balances = await binanceFutures.getFuturesAccountBalance();
      if (balances.length > 0) {
        const usdt = balances.find((b) => b.asset === 'USDT') || balances.find((b) => b.asset === 'USDC');
        if (usdt) {
          const wasZero = this.realBalance === 0;
          this.realBalance = usdt.balance;
          this.liveAvailableBalance = usdt.availableBalance;
          this.broadcastStatus();
          this.lastLoggedBalanceError = '';
          if (wasZero && this.realBalance >= 0) {
            logger.log('SUCCESS', `💰 [SALDO BINANCE LIVE TERHUBUNG] Total Saldo: $${this.realBalance.toFixed(2)} USDT | Tersedia: $${this.liveAvailableBalance.toFixed(2)} USDT`);
          }
        }
      } else if (binanceFutures.lastBalanceError) {
        if (this.lastLoggedBalanceError !== binanceFutures.lastBalanceError) {
          logger.log('WARN', `⚠️ [SINKRONISASI SALDO GAGAL] Binance: ${binanceFutures.lastBalanceError}`);
          this.lastLoggedBalanceError = binanceFutures.lastBalanceError;
        }
      }
    } catch (e: any) {
      console.error('Gagal mengambil saldo riil Binance:', e.message);
    }
  }

  private getTodayWibDate(): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
  }

  private getStartOfDayWibTimestamp(): number {
    const now = new Date();
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Jakarta',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
    }).formatToParts(now);
    const year = parseInt(parts.find((p) => p.type === 'year')!.value, 10);
    const month = parseInt(parts.find((p) => p.type === 'month')!.value, 10) - 1;
    const day = parseInt(parts.find((p) => p.type === 'day')!.value, 10);
    return Date.UTC(year, month, day) - 7 * 3600 * 1000;
  }

  private checkDailyReset() {
    const todayWib = this.getTodayWibDate();
    if (!this.lastResetDateWib) {
      this.lastResetDateWib = todayWib;
      return;
    }
    if (this.lastResetDateWib !== todayWib) {
      const oldDate = this.lastResetDateWib;
      this.lastResetDateWib = todayWib;
      this.spikesDetectedToday = 0;
      this.takeDailySnapshot(oldDate).catch((err) => {
        logger.log('WARN', `Gagal mengambil snapshot harian ${oldDate}: ${err.message}`);
      });
      this.persistState();
      logger.log('INFO', `🌅 [RESET HARIAN 00:00 WIB] Pergantian hari (${oldDate} ➔ ${todayWib} WIB). Metrik & lonjakan harian telah direset.`);
      if (this.config.triggerStrategy === 'WICK_SNIPER_ANTI_MARTINGALE') {
        const amSpike = this.getAntiMartingaleSpikeThreshold();
        logger.log('INFO', `🚀 [ANTI-MARTINGALE SPIKE WIB] Ambang batas spike aktif: ${amSpike.threshold}% (${amSpike.periodName} - ${amSpike.wibDayName} WIB).`);
      }
      this.broadcastStatus();
    }
  }

  private parseTimeToMinutes(timeStr: string): number {
    if (!timeStr || !timeStr.includes(':')) return 0;
    const [h, m] = timeStr.split(':').map((v) => parseInt(v.trim(), 10) || 0);
    return (h || 0) * 60 + (m || 0);
  }

  private isSessionWindowActive(
    startStr: string,
    endStr: string,
    nowMins: number,
    day: number,
    friCutoffMins: number,
    sched: TradingScheduleConfig
  ): boolean {
    const startMins = this.parseTimeToMinutes(startStr);
    let endMins = this.parseTimeToMinutes(endStr);
    if (endMins === 0 && startMins > 0) {
      endMins = 1440; // '00:00' atau '24:00' dianggap akhir hari jika start waktu malam
    }
    if (startMins === endMins) return false;

    if (startMins < endMins) {
      // Rentang waktu normal pada hari yang sama (misal 14:30 - 17:00, atau 19:30 - 24:00)
      let effectiveEnd = endMins;
      if (day === 5 && startMins < friCutoffMins) {
        effectiveEnd = Math.min(effectiveEnd, friCutoffMins);
      }
      return nowMins >= startMins && nowMins < effectiveEnd;
    }

    // Rentang waktu melewati tengah malam / lintas hari (misal 19:30 s/d 03:00 dini hari)
    if (nowMins >= startMins) {
      // Sesi malam (19:30 - 23:59)
  
      if (day === 5) {
        return nowMins < friCutoffMins;
      }
      return true;
    } else if (nowMins < endMins) {
      // Sesi lanjutan dini hari (00:00 - 03:00)
      if (day >= 2 && day <= 5) {
        // Selasa s/d Jumat dini hari (kelanjutan sesi malam Senin s/d Kamis)
        return true;
      } else if (day === 1) {
        // Senin dini hari: aktif jika akhir pekan tidak diblokir atau Minggu malam diizinkan re-open
        return !sched.blockWeekends || !!sched.sundayNightOpen;
      } else if (day === 6) {
        // Sabtu dini hari: hanya aktif jika blokir akhir pekan tidak aktif
        return !sched.blockWeekends;
      }
    }

    return false;
  }

  public isWithinTradingSchedule(ts: number = Date.now()): {
    allowed: boolean;
    reason?: string;
    activeSessionName?: string;
    nextSessionText?: string;
    currentWibTime: string;
    currentDayWib: string;
  } {
    // Perhitungan waktu real-time WIB (UTC + 7 Jam)
    const wibDate = new Date(ts + 7 * 3600 * 1000);
    const day = wibDate.getUTCDay(); // 0 = Minggu, 1 = Senin, ..., 5 = Jumat, 6 = Sabtu
    const hour = wibDate.getUTCHours();
    const min = wibDate.getUTCMinutes();
    const nowMins = hour * 60 + min;

    const days = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
    const currentDayWib = days[day];
    const currentWibTime = `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')} WIB`;

    const sched = this.config.schedule || this.getDefaultTradingScheduleConfig();
    if (!sched.enabled) {
      return {
        allowed: true,
        currentWibTime,
        currentDayWib,
        activeSessionName: '24/7 (Jadwal Nonaktif)',
      };
    }

    const friCutoffMins = this.parseTimeToMinutes(sched.fridayCutoffTime || '23:00');
    const sunStartMins = this.parseTimeToMinutes(sched.sundayNightStartTime || '22:00');

    // 1. Cek Blokir Jumat Malam & Akhir Pekan
    if (day === 5 && nowMins >= friCutoffMins) {
      return {
        allowed: false,
        reason: `Tutup Buku Mingguan Jumat > ${sched.fridayCutoffTime || '23:00'} WIB`,
        currentWibTime,
        currentDayWib,
        nextSessionText: sched.sundayNightOpen ? `Minggu ${sched.sundayNightStartTime || '22:00'} WIB` : 'Senin 07:00 WIB',
      };
    }

    if (sched.blockWeekends) {
      if (day === 6) {
        return {
          allowed: false,
          reason: 'Akhir Pekan (Sabtu) - Likuiditas Tipis & Pasar Choppy',
          currentWibTime,
          currentDayWib,
          nextSessionText: sched.sundayNightOpen ? `Minggu ${sched.sundayNightStartTime || '22:00'} WIB` : 'Senin 07:00 WIB',
        };
      }
      if (day === 0) {
        if (sched.sundayNightOpen && nowMins >= sunStartMins) {
          return {
            allowed: true,
            activeSessionName: `Re-Open Pasar Minggu Malam (${sched.sundayNightStartTime || '22:00'} WIB+)`,
            currentWibTime,
            currentDayWib,
          };
        }
        return {
          allowed: false,
          reason: 'Akhir Pekan (Minggu) - Likuiditas Tipis & Pasar Choppy',
          currentWibTime,
          currentDayWib,
          nextSessionText: sched.sundayNightOpen ? `Minggu ${sched.sundayNightStartTime || '22:00'} WIB` : 'Senin 07:00 WIB',
        };
      }
    }

    // 2. Evaluasi Prime Times pada Hari Kerja (Senin s/d Jumat)
    // Prime Time 3: 07:00 – 09:30 (Pagi - Arah awal candle harian & sesi Asia)
    const p3Start = this.parseTimeToMinutes(sched.primeTime3Start || '07:00');
    const p3End = this.parseTimeToMinutes(sched.primeTime3End || '09:30');
    if (sched.primeTime3Enabled !== false && this.isSessionWindowActive(sched.primeTime3Start || '07:00', sched.primeTime3End || '09:30', nowMins, day, friCutoffMins, sched)) {
      return {
        allowed: true,
        activeSessionName: sched.primeTime3Name || 'Prime Time 3 (Pagi - Sesi Asia)',
        currentWibTime,
        currentDayWib,
      };
    }

    // Prime Time 1: 14:30 – 17:00 (Sore - Awal sesi London)
    const p1Start = this.parseTimeToMinutes(sched.primeTime1Start || '14:30');
    const p1End = this.parseTimeToMinutes(sched.primeTime1End || '17:00');
    if (sched.primeTime1Enabled !== false && this.isSessionWindowActive(sched.primeTime1Start || '14:30', sched.primeTime1End || '17:00', nowMins, day, friCutoffMins, sched)) {
      return {
        allowed: true,
        activeSessionName: sched.primeTime1Name || 'Prime Time 1 (Sore - Sesi London)',
        currentWibTime,
        currentDayWib,
      };
    }

    // Prime Time 2: 19:30 – 23:30 (Malam - Sesi Utama NY Open & Indeks AS)
    const p2Start = this.parseTimeToMinutes(sched.primeTime2Start || '19:30');
    if (
      sched.primeTime2Enabled !== false &&
      this.isSessionWindowActive(sched.primeTime2Start || '19:30', sched.primeTime2End || '23:30', nowMins, day, friCutoffMins, sched)
    ) {
      return {
        allowed: true,
        activeSessionName: sched.primeTime2Name || 'Prime Time 2 (Malam - Utama NY Open)',
        currentWibTime,
        currentDayWib,
      };
    }

    // Hitung Sesi Berikutnya untuk Estimasi Tampilan
    let nextText = 'Besok 07:00 WIB';
    if (sched.primeTime3Enabled !== false && nowMins < p3Start) {
      nextText = `Pagi ${sched.primeTime3Start || '07:00'} WIB (Sesi Asia)`;
    } else if (sched.primeTime1Enabled !== false && nowMins < p1Start) {
      nextText = `Sore ${sched.primeTime1Start || '14:30'} WIB (Sesi London)`;
    } else if (sched.primeTime2Enabled !== false && nowMins < p2Start) {
      nextText = `Malam ${sched.primeTime2Start || '19:30'} WIB (Sesi New York)`;
    } else {
      if (day === 5) {
        nextText = sched.sundayNightOpen ? `Minggu ${sched.sundayNightStartTime || '22:00'} WIB` : 'Senin 07:00 WIB';
      } else {
        nextText = `Besok ${sched.primeTime3Start || '07:00'} WIB`;
      }
    }

    return {
      allowed: false,
      reason: 'Di luar rentang Prime Time operasional',
      nextSessionText: nextText,
      currentWibTime,
      currentDayWib,
    };
  }

  public getClosedTrades(): ClosedTrade[] {
    return this.closedTrades;
  }

  public getRecentSpikes(): SpikeAlert[] {
    return this.scanner.getRecentSpikes();
  }

  public getScanner(): SpikeScanner {
    return this.scanner;
  }

  public getStatus(): EngineStatus {
    this.checkDailyReset();
    const todayStartTs = this.getStartOfDayWibTimestamp();

    // Metrik Hari Ini (Sejak 00:00 WIB)
    const dailyTrades = this.closedTrades.filter((t) => t.timestamp >= todayStartTs);
    const dailyTradesCount = this.cachedDbStats ? this.cachedDbStats.dailyTrades : dailyTrades.length;
    const dailyWinsCount = this.cachedDbStats ? this.cachedDbStats.dailyWinsCount : dailyTrades.filter((t) => t.realizedPnl >= 0).length;
    const dailyLossesCount = this.cachedDbStats ? this.cachedDbStats.dailyLossesCount : (dailyTradesCount - dailyWinsCount);
    const dailyWinRate = this.cachedDbStats ? this.cachedDbStats.dailyWinRate : (dailyTradesCount > 0 ? Math.round((dailyWinsCount / dailyTradesCount) * 1000) / 10 : 0);
    const dailyPnl = this.cachedDbStats ? this.cachedDbStats.dailyPnl : Math.round(dailyTrades.reduce((acc, t) => acc + t.realizedPnl, 0) * 100) / 100;

    // Metrik All-Time (Riwayat Berjalan)
    const totalTrades = this.cachedDbStats ? this.cachedDbStats.totalTrades : this.closedTrades.length;
    const wins = this.cachedDbStats ? this.cachedDbStats.totalWins : this.closedTrades.filter((t) => t.realizedPnl >= 0).length;
    const winRate = this.cachedDbStats ? this.cachedDbStats.winRate : (totalTrades > 0 ? Math.round((wins / totalTrades) * 1000) / 10 : 0);
    const accumulatedPnl = this.cachedDbStats ? this.cachedDbStats.accumulatedPnl : Math.round(this.closedTrades.reduce((acc, t) => acc + t.realizedPnl, 0) * 100) / 100;

    if (this.config.tradingMode === 'LIVE' && this.realBalance === 0 && this.config.apiKey && this.config.apiSecret) {
      this.syncLiveBalance().then(() => this.broadcastStatus()).catch(() => { });
    }

    return {
      userId: this.userId,
      isRunning: this.isRunning,
      tradingMode: this.config.tradingMode,
      virtualBalance: Math.round(this.virtualBalance * 100) / 100,
      realBalance: this.config.tradingMode === 'LIVE' ? Math.round(this.realBalance * 100) / 100 : undefined,
      liveAvailableBalance: this.config.tradingMode === 'LIVE' ? Math.round(this.liveAvailableBalance * 100) / 100 : undefined,
      activePositionsCount: this.activePositions.size,
      spikesDetectedToday: this.spikesDetectedToday,
      totalSpikes: db.isConnected ? this.totalSpikesCount : this.scanner.getRecentSpikes().length,
      totalTrades,
      winRate,
      accumulatedPnl,
      dailyPnl,
      dailyWinRate,
      dailyTradesCount,
      dailyWinsCount,
      dailyLossesCount,
      activePositions: Array.from(this.activePositions.values()),
      recentSpikes: this.scanner.getRecentSpikes(),
      recentTrades: this.closedTrades.slice(0, 20),
      dailySnapshots: this.dailySnapshots.slice(0, 15),
      cooldownCoins: this.getMergedCooldowns(),
      monitoredCoinsCount: this.scanner.getTotalMonitoredSymbols(),
      ticksPerSecond: this.scanner.getTicksPerSecond(),
      marketDataAgeMs: this.scanner.getDataAgeMs(),
      binancePingMs: binanceFutures.lastPingMs,
      leverage: this.config.leverage || 5,
      marginType: this.config.marginType || 'CROSSED',
      usedWeight1m: binanceFutures.lastUsedWeight,
      orderCount10s: binanceFutures.getOrderCount10s(),
      wsConnected: this.isRunning && (this.config.scanner?.dataSource === 'POLLING' || binanceFutures.isConnected()),
      btcTrendStatus: this.lastBtcTrendStatus || binanceFutures.getLastBtcTrendStatus() || undefined,
      scheduleStatus: {
        enabled: this.config.schedule?.enabled ?? true,
        inWindow: this.isWithinTradingSchedule().allowed,
        currentWibTime: this.isWithinTradingSchedule().currentWibTime,
        currentDayWib: this.isWithinTradingSchedule().currentDayWib,
        activeSessionName: this.isWithinTradingSchedule().activeSessionName,
        nextSessionText: this.isWithinTradingSchedule().nextSessionText,
        reason: this.isWithinTradingSchedule().reason,
      },
      pendingSignals: Array.from(this.pendingSignals.values()),
      antiMartingaleAutoLadder: {
        enabled: !!this.config.exit?.antiMartingaleAutoLadderEnabled,
        active: this.isAntiMartingaleLadderActive(),
        ...this.getAntiMartingale20TradeWinRate(20),
        lowThreshold: this.config.exit?.antiMartingaleLadderWrLow ?? 52,
        highThreshold: this.config.exit?.antiMartingaleLadderWrHigh ?? 60,
        hysteresisBuffer: 8,
      },
      antiMartingaleSpikeStatus: {
        enabled: this.config.scanner?.dynamicWeekendSpikeEnabled !== false,
        currentThreshold: this.getAntiMartingaleSpikeThreshold().threshold,
        periodName: this.getAntiMartingaleSpikeThreshold().periodName,
        isWeekend: this.getAntiMartingaleSpikeThreshold().isWeekend,
        wibDayName: this.getAntiMartingaleSpikeThreshold().wibDayName,
      },
      macroCooldown: this.getMacroCutLossCooldownStatus(),
    };
  }

  public isMacroCutLossCoolingDown(side: 'LONG' | 'SHORT'): boolean {
    const until = this.macroCutLossCooldownUntil[side];
    if (!until) return false;
    if (Date.now() >= until) {
      delete this.macroCutLossCooldownUntil[side];
      return false;
    }
    return true;
  }

  public getMacroCutLossRemainingMinutes(side: 'LONG' | 'SHORT'): number {
    const until = this.macroCutLossCooldownUntil[side];
    if (!until || Date.now() >= until) return 0;
    return Math.ceil((until - Date.now()) / 60000);
  }

  public getMacroCutLossCooldownStatus(): {
    longUntil?: number;
    shortUntil?: number;
    longRemainingMins?: number;
    shortRemainingMins?: number;
  } {
    const longRemaining = this.getMacroCutLossRemainingMinutes('LONG');
    const shortRemaining = this.getMacroCutLossRemainingMinutes('SHORT');
    return {
      ...(longRemaining > 0 ? { longUntil: this.macroCutLossCooldownUntil.LONG, longRemainingMins: longRemaining } : {}),
      ...(shortRemaining > 0 ? { shortUntil: this.macroCutLossCooldownUntil.SHORT, shortRemainingMins: shortRemaining } : {})
    };
  }

  public async updateBtcTrendStatus(): Promise<BtcTrendStatus | null> {
    try {
      const btcTf = this.config.smartMoney?.btcTrendTimeframe || '1h';
      const btcPeriod = this.config.smartMoney?.btcTrendEmaPeriod || 50;
      const dropThresh = this.config.smartMoney?.btcDropThresholdPct ?? 1.0;
      const deadband = this.config.smartMoney?.btcTrendDeadbandPct ?? 0.25;
      const inheritSideways = this.config.smartMoney?.btcTrendInheritSideways !== false;
      const res = await binanceFutures.getBtcTrendStatus(btcTf, btcPeriod, dropThresh, deadband, inheritSideways);
      if (res) {
        this.lastBtcTrendStatus = res;
      }
      return this.lastBtcTrendStatus;
    } catch {
      return this.lastBtcTrendStatus;
    }
  }

  public getBtcTrendStatus(): BtcTrendStatus | null {
    return this.lastBtcTrendStatus || binanceFutures.getLastBtcTrendStatus();
  }

  private snapshotBtcTrend(btc?: BtcTrendSnapshot | null): BtcTrendSnapshot | undefined {
    const src = btc || this.getBtcTrendStatus();
    if (!src) return undefined;
    return {
      btcPrice: src.btcPrice,
      ema: src.ema,
      trend: src.trend,
      ...(src.priorTrend ? { priorTrend: src.priorTrend } : {}),
      ...(src.changePct !== undefined ? { changePct: src.changePct } : {}),
      ...(src.diffUsdt !== undefined ? { diffUsdt: src.diffUsdt } : {}),
      ...(src.diffPct !== undefined ? { diffPct: src.diffPct } : {}),
      timeframe: src.timeframe || '1h',
      period: src.period || 50,
      ...(src.isFlashDump !== undefined ? { isFlashDump: src.isFlashDump } : {}),
      ...(src.isFlashSurge !== undefined ? { isFlashSurge: src.isFlashSurge } : {}),
    };
  }

  private formatBtcCondition(btc?: BtcTrendSnapshot | null): string {
    if (!btc) return 'TIDAK DIKETAHUI';
    const tf = btc.timeframe || '1h';
    const period = btc.period || 50;
    const diffStr = btc.diffPct !== undefined ? ` ${btc.diffPct >= 0 ? '+' : ''}${btc.diffPct.toFixed(2)}%` : '';
    const candleStr = btc.changePct !== undefined ? ` | 1-Candle Δ: ${btc.changePct >= 0 ? '+' : ''}${btc.changePct.toFixed(2)}%` : '';
    const flagStr = btc.isFlashDump ? ' ⚠️DUMP' : (btc.isFlashSurge ? ' 🚀SURGE' : '');
    return `${btc.trend} (BTC $${Math.round(btc.btcPrice || 0).toLocaleString('en-US')} vs EMA${period} $${Math.round(btc.ema || 0).toLocaleString('en-US')} | TF ${tf}${diffStr}${candleStr}${flagStr})`;
  }

  public async analyzeSymbol(rawSymbol: string): Promise<SymbolAnalysisResult> {
    const analyzedAt = Date.now();
    let symbol = (rawSymbol || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');

    if (!symbol) {
      return {
        symbol: rawSymbol,
        found: false,
        message: 'Simbol koin tidak boleh kosong.',
        bias: { side: 'NEUTRAL', label: 'TIDAK VALID', description: 'Simbol tidak valid.', smartTraderScore: 0, whaleScore: 0, retailScore: 0, overallScore: 0 },
        botSimulation: { eligible: false, simulatedSide: 'NONE', checks: [], summary: 'Simbol kosong' },
        analyzedAt,
      };
    }

    if (!symbol.endsWith('USDT') && !symbol.endsWith('USDC') && !symbol.endsWith('BUSD')) {
      symbol += 'USDT';
    }

    // 1. Ambil data ticker 24h Binance Futures
    const ticker = await binanceFutures.getTicker24hr(symbol);
    if (!ticker) {
      return {
        symbol,
        found: false,
        message: `Simbol "${symbol}" tidak ditemukan di Binance Futures USDT-M. Pastikan koin terdaftar (contoh: BTC, SOL, ETH, DOGE, PEPE).`,
        bias: { side: 'NEUTRAL', label: 'TIDAK DITEMUKAN', description: 'Koin tidak terdaftar.', smartTraderScore: 0, whaleScore: 0, retailScore: 0, overallScore: 0 },
        botSimulation: { eligible: false, simulatedSide: 'NONE', checks: [], summary: 'Koin tidak ditemukan di Binance Futures' },
        analyzedAt,
      };
    }

    const price = parseFloat(ticker.lastPrice || '0');
    const priceChange24hPct = parseFloat(ticker.priceChangePercent || '0');
    const vol24hUsdt = parseFloat(ticker.quoteVolume || '0');
    const high24h = parseFloat(ticker.highPrice || '0');
    const low24h = parseFloat(ticker.lowPrice || '0');

    // 2. Ambil data Smart Money Metrics, Funding Rate, dan BTC Macro Trend secara paralel
    const period = this.config.smartMoney?.period || '5m';
    const [metrics, fundingRatePct, btcTrend] = await Promise.all([
      binanceFutures.getSmartMoneyMetrics(symbol, period),
      binanceFutures.getFundingRate(symbol),
      this.updateBtcTrendStatus(),
    ]);

    const sLong = metrics?.smartTraderLongRatio ?? 0.5;
    const sShort = metrics?.smartTraderShortRatio ?? 0.5;
    const wLong = metrics?.whaleLongRatio ?? 0.5;
    const wShort = metrics?.whaleShortRatio ?? 0.5;
    const rLong = metrics?.retailLongRatio ?? 0.5;
    const rShort = metrics?.retailShortRatio ?? 0.5;

    // 3. Hitung Skor Bias Pasar & Akumulasi
    const smartTraderScore = Math.round((sLong - sShort) * 100);
    const whaleScore = Math.round((wLong - wShort) * 100);
    const retailScore = Math.round((rShort - rLong) * 100); // Contrarian: retail short -> bullish
    const overallScore = Math.round(smartTraderScore * 0.45 + whaleScore * 0.35 + retailScore * 0.20);

    let side: 'STRONG_LONG' | 'LONG' | 'NEUTRAL' | 'SHORT' | 'STRONG_SHORT' | 'DIVERGENT' = 'NEUTRAL';
    let label = '🟡 NETRAL / KONSOLIDASI';
    let description = 'Tidak ada dominasi arah yang kuat antara Long dan Short.';

    if (smartTraderScore >= 20 && whaleScore <= -30) {
      side = 'DIVERGENT';
      label = '⚠️ DIVERGEN (Top Trader Long vs Paus Short)';
      description = 'Top Trader memegang posisi Long namun Paus didominasi Short. Arus saling berlawanan, waspadai risiko whipsaw / squeeze.';
    } else if (smartTraderScore <= -20 && whaleScore >= 30) {
      side = 'DIVERGENT';
      label = '⚠️ DIVERGEN (Top Trader Short vs Paus Long)';
      description = 'Top Trader memegang posisi Short namun Paus didominasi Long. Arus saling berlawanan, waspadai fakeout / rejection.';
    } else if (overallScore >= 35) {
      side = 'STRONG_LONG';
      label = '🚀 SANGAT CONDONG LONG';
      description = 'Konfluensi akumulasi Long sangat kuat dari Smart Trader dan Paus, didukung retail yang tertinggal di posisi Short.';
    } else if (overallScore >= 12) {
      side = 'LONG';
      label = '🟢 CONDONG LONG';
      description = 'Arus akumulasi pasar saat ini lebih condong ke arah Long.';
    } else if (overallScore <= -35) {
      side = 'STRONG_SHORT';
      label = '💥 SANGAT CONDONG SHORT';
      description = 'Konfluensi akumulasi Short sangat kuat dari Smart Trader dan Paus, retail terjebak di posisi Long.';
    } else if (overallScore <= -12) {
      side = 'SHORT';
      label = '🔴 CONDONG SHORT';
      description = 'Arus akumulasi pasar saat ini lebih condong ke arah Short.';
    }

    // 4. Simulasi Aturan Bot (Smart Money Scanner Checks)
    const smCfg: SmartMoneyConfig = this.config.smartMoney || ({} as SmartMoneyConfig);
    const driver = smCfg.signalDriver || 'SMART_TRADER';
    const threshLong = smCfg.thresholdLongRatio || 0.60;
    const threshShort = smCfg.thresholdShortRatio || 0.60;

    const rawFallbackWhale = smCfg.minWhaleRatio ?? 30;
    const rawMinWhaleLong = smCfg.minWhaleRatioLong ?? rawFallbackWhale;
    const rawMinWhaleShort = smCfg.minWhaleRatioShort ?? rawFallbackWhale;
    const minWhaleLong = (rawMinWhaleLong > 1 ? rawMinWhaleLong / 100 : rawMinWhaleLong);
    const minWhaleShort = (rawMinWhaleShort > 1 ? rawMinWhaleShort / 100 : rawMinWhaleShort);

    const isSmartFilterOn = smCfg.smartTraderFilterEnabled !== false;
    const isRetailTrapLongOn = smCfg.retailTrapFilterLong ?? (smCfg.retailTrapFilter !== false);
    const isRetailTrapShortOn = smCfg.retailTrapFilterShort ?? (smCfg.retailTrapFilter !== false);
    const rawTrapThreshShort = smCfg.retailTrapThresholdShort ?? 50;
    const trapThreshShort = rawTrapThreshShort > 1 ? rawTrapThreshShort / 100 : rawTrapThreshShort;
    const rawTrapThreshLong = smCfg.retailTrapThresholdLong ?? 50;
    const trapThreshLong = rawTrapThreshLong > 1 ? rawTrapThreshLong / 100 : rawTrapThreshLong;
    const isFundingOn = smCfg.fundingRateFilterEnabled !== false;
    const isBtcFilterOn = smCfg.btcTrendFilterEnabled !== false;
    const minFrShort = smCfg.minFundingRatePct ?? -0.02;
    const maxFrLong = smCfg.maxFundingRatePct ?? 0.10;
    const allowedDir = smCfg.direction || 'BOTH';

    const checks: { name: string; passed: boolean; detail: string }[] = [];

    const longPrimaryPass = driver === 'SMART_TRADER'
      ? sLong >= threshLong
      : driver === 'DUAL_CONFLUENCE'
      ? (sLong >= threshLong && wLong >= threshLong)
      : wLong >= threshLong;

    const shortPrimaryPass = driver === 'SMART_TRADER'
      ? sShort >= threshShort
      : driver === 'DUAL_CONFLUENCE'
      ? (sShort >= threshShort && wShort >= threshShort)
      : wShort >= threshShort;

    let testSide: 'LONG' | 'SHORT' | 'NONE' = 'NONE';
    if (longPrimaryPass && !shortPrimaryPass) testSide = 'LONG';
    else if (shortPrimaryPass && !longPrimaryPass) testSide = 'SHORT';
    else if (longPrimaryPass && shortPrimaryPass) testSide = sLong >= sShort ? 'LONG' : 'SHORT';
    else {
      testSide = sLong >= sShort ? 'LONG' : 'SHORT';
    }

    if (testSide === 'LONG') {
      const targetDominance = driver === 'SMART_TRADER' ? sLong : wLong;
      const driverLabel = driver === 'SMART_TRADER' ? 'Smart Trader Long' : driver === 'DUAL_CONFLUENCE' ? 'Dual Confluence Long' : 'Paus Long';
      checks.push({
        name: `Dominansi Pengemudi (${driver})`,
        passed: longPrimaryPass,
        detail: `${driverLabel}: ${(targetDominance * 100).toFixed(1)}% (Syarat: >= ${(threshLong * 100).toFixed(0)}%)`,
      });

      const whaleOk = !isSmartFilterOn || wLong >= minWhaleLong;
      checks.push({
        name: 'Rasio Searah Paus / Anti-Ekstrem',
        passed: whaleOk,
        detail: `Paus Long ${(wLong * 100).toFixed(1)}% (Syarat Min: >= ${(minWhaleLong * 100).toFixed(0)}%)`,
      });

      const retailTrapOk = !isRetailTrapLongOn || rShort >= trapThreshLong;
      checks.push({
        name: 'Konfirmasi Retail Trap',
        passed: retailTrapOk,
        detail: `Retail Short ${(rShort * 100).toFixed(1)}% (Syarat Ritel Lawan: >= ${(trapThreshLong * 100).toFixed(0)}%)`,
      });

      const frVal = fundingRatePct ?? 0;
      const frOk = !isFundingOn || frVal <= maxFrLong;
      checks.push({
        name: 'Filter Funding Rate',
        passed: frOk,
        detail: `Funding ${frVal >= 0 ? '+' : ''}${frVal.toFixed(3)}% (Batas Maks Long: <= +${maxFrLong.toFixed(2)}%)`,
      });

      const btcOk = !isBtcFilterOn || !btcTrend || btcTrend.canLong;
      const btcDiffStr = btcTrend?.diffPct !== undefined ? ` (Δ: ${btcTrend.diffPct >= 0 ? '+' : ''}${btcTrend.diffPct.toFixed(2)}%)` : '';
      const btcDesc = btcTrend ? `${btcTrend.trend}${btcTrend.priorTrend ? ` [Prior: ${btcTrend.priorTrend}]` : ''}${btcDiffStr}` : 'N/A';
      checks.push({
        name: 'Pelindung Macro BTC',
        passed: btcOk,
        detail: `BTC Macro: ${btcDesc} (Status: ${btcOk ? 'Izinkan LONG ✅' : 'Tahan LONG ⛔'})`,
      });

      const dirOk = allowedDir === 'BOTH' || allowedDir === 'LONG_ONLY';
      checks.push({
        name: 'Arah Trading Bot',
        passed: dirOk,
        detail: `Mode config: ${allowedDir}`,
      });
    } else {
      const targetDominance = driver === 'SMART_TRADER' ? sShort : wShort;
      const driverLabel = driver === 'SMART_TRADER' ? 'Smart Trader Short' : driver === 'DUAL_CONFLUENCE' ? 'Dual Confluence Short' : 'Paus Short';
      checks.push({
        name: `Dominansi Pengemudi (${driver})`,
        passed: shortPrimaryPass,
        detail: `${driverLabel}: ${(targetDominance * 100).toFixed(1)}% (Syarat: >= ${(threshShort * 100).toFixed(0)}%)`,
      });

      const whaleOk = !isSmartFilterOn || wShort >= minWhaleShort;
      checks.push({
        name: 'Rasio Searah Paus / Anti-Ekstrem',
        passed: whaleOk,
        detail: `Paus Short ${(wShort * 100).toFixed(1)}% (Syarat Min: >= ${(minWhaleShort * 100).toFixed(0)}%)`,
      });

      const retailTrapOk = !isRetailTrapShortOn || rLong >= trapThreshShort;
      checks.push({
        name: 'Konfirmasi Retail Trap',
        passed: retailTrapOk,
        detail: `Retail Long ${(rLong * 100).toFixed(1)}% (Syarat Ritel Lawan: >= ${(trapThreshShort * 100).toFixed(0)}%)`,
      });

      const frVal = fundingRatePct ?? 0;
      const frOk = !isFundingOn || frVal >= minFrShort;
      checks.push({
        name: 'Filter Funding Rate',
        passed: frOk,
        detail: `Funding ${frVal >= 0 ? '+' : ''}${frVal.toFixed(3)}% (Batas Min Short: >= ${minFrShort.toFixed(2)}%)`,
      });

      const btcOk = !isBtcFilterOn || !btcTrend || btcTrend.canShort;
      const btcDiffStr = btcTrend?.diffPct !== undefined ? ` (Δ: ${btcTrend.diffPct >= 0 ? '+' : ''}${btcTrend.diffPct.toFixed(2)}%)` : '';
      const btcDesc = btcTrend ? `${btcTrend.trend}${btcTrend.priorTrend ? ` [Prior: ${btcTrend.priorTrend}]` : ''}${btcDiffStr}` : 'N/A';
      checks.push({
        name: 'Pelindung Macro BTC',
        passed: btcOk,
        detail: `BTC Macro: ${btcDesc} (Status: ${btcOk ? 'Izinkan SHORT ✅' : 'Tahan SHORT ⛔'})`,
      });

      const dirOk = allowedDir === 'BOTH' || allowedDir === 'SHORT_ONLY';
      checks.push({
        name: 'Arah Trading Bot',
        passed: dirOk,
        detail: `Mode config: ${allowedDir}`,
      });
    }

    const allPassed = checks.every((c) => c.passed);
    const finalSimulatedSide = allPassed ? testSide : 'NONE';
    const failedChecks = checks.filter((c) => !c.passed);
    const summary = allPassed
      ? `✅ Lolos semua kriteria! Sinyal ${testSide} siap dieksekusi.`
      : `⛔ Belum memenuhi syarat entry: ${failedChecks.map((f) => f.name).join(', ')}.`;

    return {
      symbol,
      found: true,
      price,
      priceChange24hPct,
      vol24hUsdt,
      high24h,
      low24h,
      fundingRatePct,
      metrics: metrics || undefined,
      bias: {
        side,
        label,
        description,
        smartTraderScore,
        whaleScore,
        retailScore,
        overallScore,
      },
      botSimulation: {
        eligible: allPassed,
        simulatedSide: finalSimulatedSide,
        checks,
        summary,
      },
      btcTrend: btcTrend ? {
        price: btcTrend.btcPrice,
        trend: btcTrend.trend,
        priorTrend: btcTrend.priorTrend,
        diffPct: btcTrend.diffPct,
        canLong: btcTrend.canLong,
        canShort: btcTrend.canShort,
      } : undefined,
      analyzedAt,
    };
  }

  private getMergedCooldowns(): { symbol: string; until: number }[] {
    const map = new Map<string, number>();
    for (const c of this.scanner.getCooldowns()) {
      map.set(c.symbol, Math.max(map.get(c.symbol) || 0, c.until));
    }
    for (const c of this.smartMoneyScanner.getCooldowns()) {
      map.set(c.symbol, Math.max(map.get(c.symbol) || 0, c.until));
    }
    return Array.from(map.entries()).map(([symbol, until]) => ({ symbol, until }));
  }

  public onStatus(callback: (status: EngineStatus) => void) {
    this.statusListeners.push(callback);
  }

  public onConfig(callback: (config: BotConfig) => void) {
    this.configListeners.push(callback);
  }

  private broadcastStatus() {
    const status = this.getStatus();
    for (const fn of this.statusListeners) {
      fn(status);
    }
  }

  private broadcastConfig() {
    for (const fn of this.configListeners) {
      fn(this.config);
    }
  }

  /**
   * Otomatis membaca ulang konfigurasi dari Database PostgreSQL jika terjadi perubahan "dari belakang"
   */
  public async syncConfigFromDb(): Promise<boolean> {
    if (!db.isConnected) {
      await db.init().catch(() => {});
      if (!db.isConnected) return false;
    }
    try {
      if (this.userId !== 'admin') {
        const user = await db.getUserById(this.userId);
        if (!user || !user.config) return false;
        const raw = JSON.stringify(user.config);
        if (raw !== this.lastSyncedConfigJson) {
          this.lastSyncedConfigJson = raw;
          this.config = {
            ...this.config,
            ...user.config,
            tradingMode: 'PAPER',
          };
          this.scanner.updateConfig(this.config.scanner);
          if (this.config.smartMoney) {
            this.smartMoneyScanner.updateConfig(this.config.smartMoney, this.config.scanner);
          }
          this.syncScannerLifecycle();
    this.updateAntiMartingaleLadderState();
          this.broadcastConfig();
          this.broadcastStatus();
          return true;
        }
        return false;
      }

      const dbCfg = await db.loadConfig();
      if (!dbCfg) return false;
      const raw = JSON.stringify(dbCfg);
      if (raw !== this.lastSyncedConfigJson) {
        const oldBalance = this.config.paperTrading?.initialVirtualBalance;
        this.lastSyncedConfigJson = raw;
        this.config = {
          ...this.config,
          ...dbCfg,
          exit: { ...this.config.exit, ...(dbCfg.exit || {}) },
          scanner: { ...this.config.scanner, ...(dbCfg.scanner || {}) },
          grid: { ...this.config.grid, ...(dbCfg.grid || {}) },
          risk: { ...this.config.risk, ...(dbCfg.risk || {}) },
          telegram: { ...this.config.telegram, ...(dbCfg.telegram || {}) },
          schedule: { ...(this.config.schedule || this.getDefaultTradingScheduleConfig()), ...(dbCfg.schedule || {}) },
          security: { ...this.config.security, ...(dbCfg.security || {}) },
        };
        try {
          fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), 'utf-8');
        } catch (e) {}
        this.scanner.updateConfig(this.config.scanner);
        if (this.config.smartMoney) {
          this.smartMoneyScanner.updateConfig(this.config.smartMoney, this.config.scanner);
        }
        this.syncScannerLifecycle();
    this.updateAntiMartingaleLadderState();
        if (this.config.telegram) {
          telegram.updateConfig(this.config.telegram);
        }
        if (this.isRunning) {
          binanceFutures.startTickerWebSocket(this.config.scanner.dataSource, this.config.scanner.pollingIntervalMs).catch(() => {});
        }
        if (this.config.apiKey && this.config.apiSecret) {
          binanceFutures.configure(this.config.apiKey, this.config.apiSecret, this.config.isTestnet);
        }
        if (this.config.tradingMode === 'LIVE') {
          binanceFutures.startUserDataStream().catch(() => {});
          this.syncLiveBalance().catch(() => { });
        }
        if (
          this.config.paperTrading?.initialVirtualBalance !== undefined &&
          this.config.paperTrading.initialVirtualBalance !== oldBalance
        ) {
          this.virtualBalance = this.config.paperTrading.initialVirtualBalance;
          this.persistState();
          logger.log('INFO', `💰 Saldo Paper Trading disesuaikan ke $${this.virtualBalance.toFixed(2)} USDT.`);
        }
        logger.log('INFO', '🔄 [DATABASE AUTO-SYNC] Konfigurasi bot otomatis diperbarui dari PostgreSQL!');
        this.broadcastConfig();
        this.broadcastStatus();
        return true;
      }

      // Cek apakah ada perubahan saldo atau reset status manual di tabel wicksniper_state (hanya jika tidak ada posisi floating)
      if (this.activePositions.size === 0) {
        const dbState = await db.loadState(this.userId);
        if (dbState && typeof dbState.virtualBalance === 'number') {
          if (Math.abs(dbState.virtualBalance - this.virtualBalance) > 0.01) {
            this.virtualBalance = dbState.virtualBalance;
            this.broadcastStatus();
          }
        }
        if (dbState && typeof dbState.spikesToday === 'number' && dbState.spikesToday !== this.spikesDetectedToday) {
          this.spikesDetectedToday = dbState.spikesToday;
          this.broadcastStatus();
        }
      }
    } catch (e: any) {
      // ignore
    }
    return false;
  }

  public async syncTradesFromDb(): Promise<void> {
    if (!db.isConnected) return;
    try {
      const isPaper = this.config.tradingMode === 'PAPER';
      const [recentTrades, dbStats, spikesCount] = await Promise.all([
        db.loadRecentTrades(50, isPaper, this.userId),
        db.getTradeStats(this.getStartOfDayWibTimestamp(), isPaper, this.userId),
        db.getSpikesCount(this.userId),
      ]);
      if (recentTrades && recentTrades.length >= 0) {
        this.closedTrades = recentTrades;
        this.updateAntiMartingaleLadderState();
      }
      if (dbStats) {
        this.cachedDbStats = dbStats;
      }
      if (typeof spikesCount === 'number') {
        this.totalSpikesCount = spikesCount;
        if (spikesCount === 0) {
          this.scanner.setRecentSpikes([]);
          this.activeSimSpikes.clear();
          this.spikesDetectedToday = 0;
        }
      }
    } catch (e: any) {
      // ignore
    }
  }

  public async setVirtualBalance(balance: number): Promise<void> {
    if (!Number.isFinite(balance) || balance < 0) return;
    this.virtualBalance = balance;
    this.config.paperTrading = {
      ...(this.config.paperTrading || {}),
      initialVirtualBalance: balance,
    };
    await this.persistState();
    this.broadcastConfig();
    this.broadcastStatus();
  }

  public resetDemoWallet() {
    this.virtualBalance = this.config.paperTrading?.initialVirtualBalance || 245;
    this.closedTrades = [];
    this.cachedDbStats = null;
    this.activePositions.clear();
    this.pendingSignals.clear();
    this.spikesDetectedToday = 0;
    this.totalSpikesCount = 0;
    this.scanner.setRecentSpikes([]);
    this.activeSimSpikes.clear();
    db.clearAllTrades(this.userId, true).catch(() => { });
    db.saveState(this.virtualBalance, [], 0, this.userId).catch(() => { });
    logger.log('INFO', '🧹 Saldo dan riwayat trade demo berhasil di-reset.');
    this.broadcastStatus();
  }

  public async sendHeartbeatReport(): Promise<void> {
    if (!telegram.isConfigured()) return;
    const isLive = this.config.tradingMode === 'LIVE';
    const balanceStr = isLive
      ? `$${this.realBalance.toFixed(2)} USDT (Bebas: $${this.liveAvailableBalance.toFixed(2)})`
      : `$${this.virtualBalance.toFixed(2)} USDT`;
    const status = this.getStatus();
    await telegram.notifyHeartbeat({
      tradingMode: this.config.tradingMode,
      balanceStr,
      dailyPnl: status.dailyPnl ?? 0,
      dailyWins: status.dailyWinsCount || 0,
      dailyLosses: status.dailyLossesCount || 0,
      activePositionsCount: this.activePositions.size,
      monitoredCoins: this.scanner.getTotalMonitoredSymbols(),
      ticksPerSecond: this.scanner.getTicksPerSecond(),
      marketDataStale: (status.marketDataAgeMs ?? 0) >= 3000,
    });
  }

  /**
   * Mengambil snapshot harga tertinggi dan terendah selama 30 menit setelah trading selesai.
   * Tracking bersifat independen per tradeId, sehingga jika koin yang sama ditransaksikan
   * berulang kali dalam 30 menit, masing-masing posisi tetap memiliki data snapshot yang presisi.
   */
  public async fetchPostExitSnapshot(trade: ClosedTrade): Promise<PostExitSnapshot | null> {
    if (trade.postExit30m && trade.postExit30m.isComplete) {
      return trade.postExit30m;
    }

    const exitTime = trade.timestamp;
    if (!exitTime || isNaN(exitTime) || exitTime <= 0) return null;

    const now = Date.now();
    const elapsedMs = Math.max(0, now - exitTime);
    const minutesSinceExit = elapsedMs / 60_000;

    try {
      const client = await binanceFutures.getHttpClient();
      const res = await client.get('/fapi/v1/klines', {
        params: {
          symbol: trade.symbol,
          interval: '1m',
          startTime: exitTime,
          limit: 30,
        },
        timeout: 8000,  // Naik dari 3500ms ke 8000ms untuk handle network congestion
      });

      if (!Array.isArray(res.data) || res.data.length === 0) {
        return trade.postExit30m || null;
      }

      let highest = trade.exitPrice;
      let lowest = trade.exitPrice;

      for (const candle of res.data) {
        const h = parseFloat(candle[2]);
        const l = parseFloat(candle[3]);
        if (!isNaN(h) && h > highest) highest = h;
        if (!isNaN(l) && l > 0 && l < lowest) lowest = l;
      }

      // Tandai complete jika waktu sudah >= 30 menit dan candle terambil minimal 29
      const isComplete = minutesSinceExit >= 30 && res.data.length >= 29;
      const highestDiffPct = trade.exitPrice > 0 ? ((highest - trade.exitPrice) / trade.exitPrice) * 100 : 0;
      const lowestDiffPct = trade.exitPrice > 0 ? ((lowest - trade.exitPrice) / trade.exitPrice) * 100 : 0;

      const snapshot: PostExitSnapshot = {
        highestPrice: parseFloat(highest.toFixed(8)),
        lowestPrice: parseFloat(lowest.toFixed(8)),
        highestDiffPct: parseFloat(highestDiffPct.toFixed(2)),
        lowestDiffPct: parseFloat(lowestDiffPct.toFixed(2)),
        minutesTracked: Math.min(30, res.data.length),
        isComplete,
        updatedAt: now,
      };

      trade.postExit30m = snapshot;

      // Sinkronkan ke array memory internal closedTrades
      const memoryTrade = this.closedTrades.find((t) => t.id === trade.id);
      if (memoryTrade) {
        memoryTrade.postExit30m = snapshot;
      }

      // Simpan ke DB bila terhubung
      db.updateTradePostExit(trade.id, snapshot).catch(() => {});

      return snapshot;
    } catch (e: any) {
      logger.log('WARN', `⚠️ [POST-EXIT 30M] Gagal mengambil snapshot 30m ${trade.symbol} (${trade.id}): ${e.message}`, trade.symbol);
      return trade.postExit30m || null;
    }
  }

  public async checkPendingPostExitSnapshots(): Promise<void> {
    const now = Date.now();
    const pending = this.closedTrades.filter(
      (t) => !t.postExit30m?.isComplete && now - t.timestamp >= 30 * 60_000 && now - t.timestamp <= 7 * 86400_000
    );
    if (pending.length === 0) return;

    for (const trade of pending.slice(0, 3)) {
      await this.fetchPostExitSnapshot(trade);
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  /**
   * Helper bersama: memajukan simulasi pengisian jaring atas & hitung ulang rata-rata TP/SL (SHORT WickSniper & LONG Anti-Martingale)
   */
  private advanceSimPlannedLayers(
    sim: SpikeSimResult,
    triggerHighPrice: number,
    isAntiMartingale: boolean,
    tpPct: number,
    slPct: number
  ): void {
    if (!sim.plannedLayers || sim.plannedLayers.length === 0 || isNaN(triggerHighPrice)) return;
    let layersChanged = false;
    const currentFilled = sim.layersFilled || 1;
    for (let k = currentFilled; k < sim.plannedLayers.length; k++) {
      const lay = sim.plannedLayers[k];
      if (triggerHighPrice >= lay.price) {
        lay.filled = true;
        sim.layersFilled = k + 1;
        layersChanged = true;
      } else {
        break;
      }
    }

    if (layersChanged || !sim.avgEntryPrice) {
      let totalQty = 0;
      let totalCost = 0;
      let totalMargin = 0;
      const count = sim.layersFilled || 1;
      for (let k = 0; k < count; k++) {
        const lay = sim.plannedLayers[k];
        totalQty += lay.qty;
        totalCost += lay.price * lay.qty;
        totalMargin += lay.marginUsdt;
      }
      if (totalQty > 0) {
        sim.avgEntryPrice = parseFloat((totalCost / totalQty).toFixed(8));
        sim.simulatedMarginUsed = parseFloat(totalMargin.toFixed(2));
        if (isAntiMartingale) {
          sim.isBepTriggered = false;
          sim.targetTpPrice = parseFloat((sim.avgEntryPrice * (1 + tpPct / 100)).toFixed(8));
          sim.hardSlPrice = parseFloat((sim.avgEntryPrice * (1 - slPct / 100)).toFixed(8));
        } else {
          const bepTrigger = this.config.exit?.bepMaxLayersTrigger || 5;
          const isBep = this.config.exit?.bepDefenseEnabled && count >= bepTrigger;
          sim.isBepTriggered = isBep;
          if (isBep) {
            const bepBuffer = this.config.exit?.bepBufferPct || 0.2;
            sim.targetTpPrice = parseFloat((sim.avgEntryPrice * (1 - bepBuffer / 100)).toFixed(8));
          } else {
            sim.targetTpPrice = parseFloat((sim.avgEntryPrice * (1 - tpPct / 100)).toFixed(8));
          }
          sim.hardSlPrice = parseFloat((sim.avgEntryPrice * (1 + slPct / 100)).toFixed(8));
        }
      }
    }
  }

  /**
   * Mengupdate simulasi pergerakan harga untuk koin-koin yang ditolak (Shadow Trading) secara real-time
   */
  private updateActiveSimSpikes(): void {
    if (this.activeSimSpikes.size === 0) return;
    const now = Date.now();
    const maxHoldMinutes = this.config.exit?.maxHoldMinutes || 45;
    const maxHoldMs = maxHoldMinutes * 60_000;

    for (const [id, alert] of this.activeSimSpikes.entries()) {
      if (!alert.simResult || alert.simResult.isComplete) {
        this.activeSimSpikes.delete(id);
        continue;
      }

      const livePrice = this.scanner.getCurrentPrice(alert.symbol);
      if (!livePrice || livePrice <= 0) {
        if (now - alert.timestamp > maxHoldMs + 5 * 60_000) {
          this.activeSimSpikes.delete(id);
        }
        continue;
      }

      const sim = alert.simResult;
      const elapsedMs = Math.max(0, now - alert.timestamp);
      const elapsedMinutes = Math.floor(elapsedMs / 60_000);
      sim.durationMinutes = elapsedMinutes;
      sim.updatedAt = now;

      // Update harga tertinggi (MAE untuk SHORT) & terendah (MFE untuk SHORT)
      if (livePrice > sim.highestPrice) {
        sim.highestPrice = livePrice;
      }
      if (livePrice < sim.lowestPrice) {
        sim.lowestPrice = livePrice;
      }

      if (sim.hypotheticalEntryPrice > 0) {
        sim.highestDiffPct = parseFloat((((sim.highestPrice - sim.hypotheticalEntryPrice) / sim.hypotheticalEntryPrice) * 100).toFixed(2));
        sim.lowestDiffPct = parseFloat((((sim.lowestPrice - sim.hypotheticalEntryPrice) / sim.hypotheticalEntryPrice) * 100).toFixed(2));
      }

      const isLong = sim.side === 'LONG';
      const isAntiMartingaleSim = isLong && (alert.paramsSnapshot?.strategy === 'WICK_SNIPER_ANTI_MARTINGALE' || (!!sim.plannedLayers && sim.plannedLayers.length > 0));
      const lev = sim.leverage || this.config.leverage || 5;
      sim.leverage = lev;
      const tpPct = (isLong && !isAntiMartingaleSim)
        ? this.config.momentumLong?.takeProfitPct ?? 6
        : this.config.exit?.takeProfitPct ?? 1.6;
      const slPct = (isLong && !isAntiMartingaleSim)
        ? this.config.momentumLong?.stopLossPct ?? 2.5
        : this.config.exit?.hardStopLossPct ?? 3.5;

      // Update grid layers fill secara dinamis jika harga naik ke layer-layer berikutnya (SHORT averaging & LONG pyramiding)
      if (!isLong || isAntiMartingaleSim) {
        this.advanceSimPlannedLayers(sim, livePrice, isAntiMartingaleSim, tpPct, slPct);
      }

      const effectiveEntry = sim.avgEntryPrice || sim.hypotheticalEntryPrice;

      // Evaluasi Take Profit
      const hitTp = isLong ? livePrice >= sim.targetTpPrice : livePrice <= sim.targetTpPrice;
      if (hitTp) {
        sim.outcome = 'MISSED_TP';
        const gainPct = isLong
          ? ((sim.targetTpPrice - effectiveEntry) / effectiveEntry) * 100
          : ((effectiveEntry - sim.targetTpPrice) / effectiveEntry) * 100;
        sim.priceMovePct = parseFloat(gainPct.toFixed(2));
        sim.simulatedPnlPct = parseFloat((gainPct * lev).toFixed(2));
        sim.simulatedRealizedPnl = parseFloat(((sim.simulatedMarginUsed || 5) * (sim.simulatedPnlPct / 100)).toFixed(2));
        sim.isComplete = true;
        this.activeSimSpikes.delete(id);
        db.updateSpikeSimResult(id, sim).catch(() => {});
        continue;
      }

      // Evaluasi Hard Stop Loss:
      // Pada SHORT ber-jaring: SL HANYA memicu jika seluruh layer jaring telah terisi penuh
      const allLayersFilled = !sim.plannedLayers || (sim.layersFilled || 1) >= sim.plannedLayers.length;
      const hitSl = isLong ? livePrice <= sim.hardSlPrice : (allLayersFilled && livePrice >= sim.hardSlPrice);
      if (hitSl) {
        sim.outcome = 'SAVED_SL';
        const lossPct = isLong
          ? ((sim.hardSlPrice - effectiveEntry) / effectiveEntry) * 100
          : -((sim.hardSlPrice - effectiveEntry) / effectiveEntry) * 100;
        sim.priceMovePct = parseFloat(lossPct.toFixed(2));
        sim.simulatedPnlPct = parseFloat((lossPct * lev).toFixed(2));
        sim.simulatedRealizedPnl = parseFloat(((sim.simulatedMarginUsed || (isLong ? 5 : 61.25)) * (sim.simulatedPnlPct / 100)).toFixed(2));
        sim.isComplete = true;
        this.activeSimSpikes.delete(id);
        db.updateSpikeSimResult(id, sim).catch(() => {});
        continue;
      }

      // Evaluasi Timeout jika durasi pengamatan melebihi batas waktu
      if (elapsedMs >= maxHoldMs) {
        sim.outcome = 'TIMEOUT';
        const diffPct = isLong
          ? ((livePrice - effectiveEntry) / effectiveEntry) * 100
          : ((effectiveEntry - livePrice) / effectiveEntry) * 100;
        sim.priceMovePct = parseFloat(diffPct.toFixed(2));
        sim.simulatedPnlPct = parseFloat((diffPct * lev).toFixed(2));
        sim.simulatedRealizedPnl = parseFloat(((sim.simulatedMarginUsed || 5) * (sim.simulatedPnlPct / 100)).toFixed(2));
        sim.isComplete = true;
        this.activeSimSpikes.delete(id);
        db.updateSpikeSimResult(id, sim).catch(() => {});
        continue;
      }

      // Update PnL berjalan secara berkala
      const currentDiffPct = isLong
        ? ((livePrice - effectiveEntry) / effectiveEntry) * 100
        : ((effectiveEntry - livePrice) / effectiveEntry) * 100;
      sim.priceMovePct = parseFloat(currentDiffPct.toFixed(2));
      sim.simulatedPnlPct = parseFloat((currentDiffPct * lev).toFixed(2));
      sim.simulatedRealizedPnl = parseFloat(((sim.simulatedMarginUsed || 5) * (sim.simulatedPnlPct / 100)).toFixed(2));
      if (Math.floor(elapsedMs / 1000) % 10 === 0) {
        db.updateSpikeSimResult(id, sim).catch(() => {});
      }
    }
  }

  /**
   * Memeriksa simulasi spike yang belum selesai setelah batas maxHoldMinutes (misal bot baru restart)
   */
  public async checkPendingSpikeSimulations(): Promise<void> {
    const now = Date.now();
    const maxHoldMinutes = this.config.exit?.maxHoldMinutes || 45;
    const spikesToCheck = this.scanner.getRecentSpikes().filter(
      (s) => s.status === 'SKIPPED' && s.simResult && !s.simResult.isComplete && now - s.timestamp >= maxHoldMinutes * 60_000
    );

    if (spikesToCheck.length === 0) return;

    for (const spike of spikesToCheck.slice(0, 3)) {
      await this.evaluateSpikeSimulationWithKlines(spike);
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  /**
   * Mengambil candle 1m Binance untuk menyelesaikan evaluasi simulasi spike yang belum tuntas
   */
  public async evaluateSpikeSimulationWithKlines(spike: SpikeAlert): Promise<SpikeSimResult | null> {
    if (!spike.simResult || spike.simResult.isComplete) return spike.simResult || null;
    const sim = spike.simResult;
    if (sim.hypotheticalEntryPrice <= 0) return sim;

    try {
      const maxHoldMinutes = sim.maxHoldMinutes || this.config.exit?.maxHoldMinutes || 45;
      const client = await binanceFutures.getHttpClient();
      const res = await client.get('/fapi/v1/klines', {
        params: {
          symbol: spike.symbol,
          interval: '1m',
          startTime: spike.timestamp,
          limit: Math.min(100, Math.max(30, maxHoldMinutes)),
        },
        timeout: 8000,  // Naik dari 3500ms ke 8000ms untuk handle network congestion
      });

      if (!Array.isArray(res.data) || res.data.length === 0) {
        return sim;
      }

      let highest = sim.hypotheticalEntryPrice;
      let lowest = sim.hypotheticalEntryPrice;
      let outcome: SpikeSimResult['outcome'] = 'TRACKING';
      let simulatedPnlPct = 0;
      let hitMinute = res.data.length;

      const isLong = sim.side === 'LONG';
      const isAntiMartingaleSim = isLong && (spike.paramsSnapshot?.strategy === 'WICK_SNIPER_ANTI_MARTINGALE' || (!!sim.plannedLayers && sim.plannedLayers.length > 0));
      const lev = sim.leverage || this.config.leverage || 5;
      sim.leverage = lev;
      const tpPct = (isLong && !isAntiMartingaleSim)
        ? this.config.momentumLong?.takeProfitPct ?? 6
        : this.config.exit?.takeProfitPct ?? 1.6;
      const slPct = (isLong && !isAntiMartingaleSim)
        ? this.config.momentumLong?.stopLossPct ?? 2.5
        : this.config.exit?.hardStopLossPct ?? 3.5;

      for (let i = 0; i < res.data.length; i++) {
        const c = res.data[i];
        const h = parseFloat(c[2]);
        const l = parseFloat(c[3]);
        if (!isNaN(h) && h > highest) highest = h;
        if (!isNaN(l) && l > 0 && l < lowest) lowest = l;

        // Dynamic grid fill check pada candle ini (SHORT averaging & LONG pyramiding)
        if (!isLong || isAntiMartingaleSim) {
          this.advanceSimPlannedLayers(sim, h, isAntiMartingaleSim, tpPct, slPct);
        }

        const effectiveEntry = sim.avgEntryPrice || sim.hypotheticalEntryPrice;
        const allLayersFilled = !sim.plannedLayers || (sim.layersFilled || 1) >= sim.plannedLayers.length;
        const hitSl = isLong ? (!isNaN(l) && l <= sim.hardSlPrice) : (allLayersFilled && !isNaN(h) && h >= sim.hardSlPrice);
        const hitTp = isLong ? (!isNaN(h) && h >= sim.targetTpPrice) : (!isNaN(l) && l <= sim.targetTpPrice);

        if (hitTp && !hitSl) {
          outcome = 'MISSED_TP';
          const gainPct = isLong
            ? ((sim.targetTpPrice - effectiveEntry) / effectiveEntry) * 100
            : ((effectiveEntry - sim.targetTpPrice) / effectiveEntry) * 100;
          sim.priceMovePct = parseFloat(gainPct.toFixed(2));
          simulatedPnlPct = parseFloat((gainPct * lev).toFixed(2));
          sim.simulatedRealizedPnl = parseFloat(((sim.simulatedMarginUsed || 5) * (simulatedPnlPct / 100)).toFixed(2));
          hitMinute = i + 1;
          break;
        } else if (hitSl && !hitTp) {
          outcome = 'SAVED_SL';
          const lossPct = isLong
            ? ((sim.hardSlPrice - effectiveEntry) / effectiveEntry) * 100
            : -((sim.hardSlPrice - effectiveEntry) / effectiveEntry) * 100;
          sim.priceMovePct = parseFloat(lossPct.toFixed(2));
          simulatedPnlPct = parseFloat((lossPct * lev).toFixed(2));
          sim.simulatedRealizedPnl = parseFloat(((sim.simulatedMarginUsed || (isLong ? 5 : 61.25)) * (simulatedPnlPct / 100)).toFixed(2));
          hitMinute = i + 1;
          break;
        } else if (hitSl && hitTp) {
          outcome = 'SAVED_SL';
          const lossPct = isLong
            ? ((sim.hardSlPrice - effectiveEntry) / effectiveEntry) * 100
            : -((sim.hardSlPrice - effectiveEntry) / effectiveEntry) * 100;
          sim.priceMovePct = parseFloat(lossPct.toFixed(2));
          simulatedPnlPct = parseFloat((lossPct * lev).toFixed(2));
          sim.simulatedRealizedPnl = parseFloat(((sim.simulatedMarginUsed || (isLong ? 5 : 61.25)) * (simulatedPnlPct / 100)).toFixed(2));
          hitMinute = i + 1;
          break;
        }
      }

      const now = Date.now();
      const minutesSinceSpike = (now - spike.timestamp) / 60_000;
      const isComplete = outcome !== 'TRACKING' || (minutesSinceSpike >= maxHoldMinutes && res.data.length >= (maxHoldMinutes - 1));

      if (outcome === 'TRACKING' && isComplete) {
        outcome = 'TIMEOUT';
        const lastClose = parseFloat(res.data[res.data.length - 1][4]);
        const effectiveEntry = sim.avgEntryPrice || sim.hypotheticalEntryPrice;
        const diffPct = isLong
          ? ((lastClose - effectiveEntry) / effectiveEntry) * 100
          : ((effectiveEntry - lastClose) / effectiveEntry) * 100;
        sim.priceMovePct = parseFloat(diffPct.toFixed(2));
        simulatedPnlPct = parseFloat((diffPct * lev).toFixed(2));
        sim.simulatedRealizedPnl = parseFloat(((sim.simulatedMarginUsed || 5) * (simulatedPnlPct / 100)).toFixed(2));
      }

      sim.highestPrice = parseFloat(highest.toFixed(8));
      sim.lowestPrice = parseFloat(lowest.toFixed(8));
      sim.highestDiffPct = parseFloat((((highest - sim.hypotheticalEntryPrice) / sim.hypotheticalEntryPrice) * 100).toFixed(2));
      sim.lowestDiffPct = parseFloat((((lowest - sim.hypotheticalEntryPrice) / sim.hypotheticalEntryPrice) * 100).toFixed(2));
      sim.outcome = outcome;
      sim.simulatedPnlPct = simulatedPnlPct;
      sim.durationMinutes = hitMinute;
      sim.maxHoldMinutes = maxHoldMinutes;
      sim.isComplete = isComplete;
      sim.updatedAt = now;

      if (isComplete) {
        this.activeSimSpikes.delete(spike.id);
      }
      db.updateSpikeSimResult(spike.id, sim).catch(() => {});

      return sim;
    } catch (e: any) {
      return sim;
    }
  }

  public getSmartMoneyScanner(): SmartMoneyScanner {
    return this.smartMoneyScanner;
  }

  private async handleSmartMoneySignal(signal: SmartMoneySignal) {
    if (!this.isRunning) return;
    if (this.config.triggerStrategy === 'WICK_SNIPER' || this.config.triggerStrategy === 'WICK_SNIPER_ANTI_MARTINGALE') return;
    if (this.config.smartMoney?.enabled === false) return;

    const symbol = signal.symbol;
    if (this.smartMoneyScanner.isCoolingDown(symbol) || this.scanner.isCoolingDown(symbol)) return;
    if (this.activePositions.has(symbol) || this.deployingSymbols.has(symbol) || this.pendingSignals.has(symbol)) return;

    // Sinkronisasi Sinyal dengan BTC Macro Guard
    const btcTrend = this.getBtcTrendStatus();
    if (this.config.smartMoney?.btcTrendFilterEnabled !== false && btcTrend) {
      if (signal.side === 'LONG' && !btcTrend.canLong) return;
      if (signal.side === 'SHORT' && !btcTrend.canShort) return;
    }

    // Proteksi Cooldown Pasca Macro Cut-Loss
    if (this.isMacroCutLossCoolingDown(signal.side)) {
      const remainingMinutes = this.getMacroCutLossRemainingMinutes(signal.side);
      logger.log(
        'INFO',
        `⏳ [MACRO COOLDOWN SKIP] Sinyal Smart Money ${symbol} (${signal.side}) diabaikan: Masih dalam masa jeda pasca Macro Cut-Loss BTC (${remainingMinutes} menit tersisa).`,
        symbol
      );
      return;
    }

    // Proteksi Jadwal Operasional (Prime Time Saja)
    const scheduleCheck = this.isWithinTradingSchedule();
    if (!scheduleCheck.allowed) {
      logger.log(
        'INFO',
        `⏳ [JADWAL SKIP] Sinyal Smart Money ${symbol} (${signal.side}) diabaikan: ${scheduleCheck.currentDayWib} ${scheduleCheck.currentWibTime} di luar prime time (${scheduleCheck.reason}). Next: ${scheduleCheck.nextSessionText || '-'}.`,
        symbol
      );
      return;
    }

    const maxConcurrent = Math.max(
      this.config.smartMoney?.maxConcurrentPositions || 0,
      this.config.grid?.maxConcurrentCoins || 0
    ) || 3;
    const currentActiveAndDeploying = this.activePositions.size + this.deployingSymbols.size;
    if (currentActiveAndDeploying >= maxConcurrent) {
      const now = Date.now();
      if (now - this.lastQuotaWarnAt >= 60000) {
        this.lastQuotaWarnAt = now;
        logger.log(
          'INFO',
          `⏸️ [KUOTA POSISI PENUH] Slot posisi aktif (${currentActiveAndDeploying}/${maxConcurrent}) terisi penuh. Sinyal ${signal.symbol} (${signal.side}) menunggu salah satu posisi Take Profit/Close sebelum membuka posisi baru.`
        );
      }
      return;
    }

    // Proteksi Circuit Breaker Harian
    const maxDailyLoss = this.config.risk?.maxDailyLossUsdt ?? 0;
    if (maxDailyLoss > 0) {
      const todayStartTs = this.getStartOfDayWibTimestamp();
      const currentDailyPnl = this.cachedDbStats
        ? this.cachedDbStats.dailyPnl
        : Math.round(this.closedTrades.filter(t => t.timestamp >= todayStartTs && (this.config.tradingMode === 'PAPER' ? t.isPaper : !t.isPaper)).reduce((acc, t) => acc + t.realizedPnl, 0) * 100) / 100;
      if (currentDailyPnl <= -Math.abs(maxDailyLoss)) {
        logger.log('WARN', `🛑 [CIRCUIT BREAKER] Eksekusi Smart Money ${symbol} dibatalkan karena batas kerugian harian tercapai.`, symbol);
        return;
      }
    }

    const smCfg = this.config.smartMoney || this.getDefaultSmartMoneyConfig();
    const cooldownMins = smCfg.cooldownMinutes || 30;
    this.smartMoneyScanner.setCooldown(symbol, cooldownMins);

    const effectiveDriver = signal.signalDriver || smCfg.signalDriver || 'SMART_TRADER';
    const driverTag = effectiveDriver === 'SMART_TRADER' ? '🧠 [SMART TRADER SIGNAL]' : effectiveDriver === 'DUAL_CONFLUENCE' ? '🎯 [DUAL CONFLUENCE SIGNAL]' : '🐋 [WHALE SIGNAL]';
    logger.log(
      'SNIPER',
      `${driverTag} ${symbol} terdeteksi: Arah ${signal.side} | ${signal.reason} | Harga Awal: $${formatCryptoPrice(signal.currentPrice)}. Menyiapkan eksekusi...`,
      symbol
    );

    // MODE 1: Direct Market Execution (Eksekusi Langsung)
    if (smCfg.executionMode === 'DIRECT_MARKET' || smCfg.pullbackConfirmationEnabled === false) {
      this.deployingSymbols.add(symbol);
      try {
        await this.deploySmartMoneyPosition(signal);
      } catch (err: any) {
        logger.log('ERROR', `❌ [SMART MONEY DEPLOY ERROR] ${symbol}: ${err?.message || err}`, symbol);
      } finally {
        this.deployingSymbols.delete(symbol);
      }
      return;
    }

    // MODE 2: The Golden Triad 2-Stage Execution (Signal -> Pending Watchlist -> Armed -> Trailing Rebound Trigger)
    const isLong = signal.side === 'LONG';
    const anchor = smCfg.pullbackTargetAnchor || 'WHALE_VWAP_OR_ATR';
    const whaleAvg = isLong
      ? (signal.whaleAvgEntry || signal.smartTraderLongAvgEntry)
      : (signal.whaleAvgEntry || signal.smartTraderShortAvgEntry);

    let targetEntryPrice = signal.currentPrice;
    let anchorType: 'WHALE_VWAP' | 'ATR_OFFSET' | 'PERCENT' = 'PERCENT';

    if (anchor !== 'ATR_ONLY' && anchor !== 'PERCENT_ONLY' && whaleAvg && whaleAvg > 0) {
      const maxPrem = (smCfg.whaleMaxPremiumPct ?? 0.15) / 100;
      targetEntryPrice = isLong ? whaleAvg * (1 + maxPrem) : whaleAvg * (1 - maxPrem);
      anchorType = 'WHALE_VWAP';
    } else if (anchor !== 'PERCENT_ONLY' && signal.atr && signal.atr > 0) {
      const atrMult = smCfg.atrPullbackMultiplier ?? 0.4;
      targetEntryPrice = isLong ? (signal.currentPrice - signal.atr * atrMult) : (signal.currentPrice + signal.atr * atrMult);
      anchorType = 'ATR_OFFSET';
    } else {
      const minDip = (smCfg.pullbackMinPct || 0.4) / 100;
      targetEntryPrice = isLong ? signal.currentPrice * (1 - minDip) : signal.currentPrice * (1 + minDip);
      anchorType = 'PERCENT';
    }

    // Batas Invalidasi: Jika harga jebol melewati batas toleransi modal Paus (tren rusak)
    const invThresh = (smCfg.invalidationThresholdPct ?? 1.2) / 100;
    const refPrice = (whaleAvg && whaleAvg > 0) ? whaleAvg : signal.currentPrice;
    const invalidationPrice = isLong ? refPrice * (1 - invThresh) : refPrice * (1 + invThresh);

    const ttlMins = smCfg.signalTtlMinutes || 30;
    const expiresAt = Date.now() + ttlMins * 60 * 1000;

    // Cek apakah harga saat ini sudah berada di area diskon
    const inDiscount = isLong ? (signal.currentPrice <= targetEntryPrice) : (signal.currentPrice >= targetEntryPrice);
    const initialStatus: 'ARMED' | 'WAITING_DISCOUNT' = inDiscount ? 'ARMED' : 'WAITING_DISCOUNT';

    const watchItem: PendingSignalWatchlistItem = {
      id: `${symbol}-${Date.now()}`,
      symbol,
      side: signal.side,
      signalDriver: effectiveDriver,
      signalPrice: signal.currentPrice,
      whaleAvgEntry: whaleAvg,
      atr: signal.atr,
      targetEntryPrice,
      invalidationPrice,
      status: initialStatus,
      lowestPrice: isLong ? signal.currentPrice : undefined,
      highestPrice: !isLong ? signal.currentPrice : undefined,
      currentPrice: signal.currentPrice,
      currentReboundPct: 0,
      targetReboundPct: isLong
        ? (smCfg.reboundThresholdPct ?? 0.15)
        : (smCfg.reboundThresholdShortPct ?? smCfg.reboundThresholdPct ?? 0.15),
      createdAt: Date.now(),
      expiresAt,
      armedAt: inDiscount ? Date.now() : undefined,
      reason: signal.reason || 'Smart Money Signal',
      anchorType,
      signal,
    };

    this.pendingSignals.set(symbol, watchItem);

    const anchorDesc = anchorType === 'WHALE_VWAP'
      ? `Modal Paus $${formatCryptoPrice(whaleAvg!)} (±${smCfg.whaleMaxPremiumPct ?? 0.15}%)`
      : anchorType === 'ATR_OFFSET'
      ? `ATR Offset $${formatCryptoPrice(signal.atr || 0)} (x${smCfg.atrPullbackMultiplier ?? 0.4})`
      : `Diskon -${smCfg.pullbackMinPct || 0.4}%`;

    if (initialStatus === 'ARMED') {
      logger.log(
        'SNIPER',
        `🎯 [PULLBACK ARMED] ${symbol} ${signal.side}: Harga sudah di area diskon target $${formatCryptoPrice(targetEntryPrice)} (${anchorDesc})! Mengaktifkan Trailing Rebound (+${watchItem.targetReboundPct}%)...`,
        symbol
      );
    } else {
      logger.log(
        'INFO',
        `📋 [2-STAGE WATCHLIST] ${symbol} ${signal.side} masuk antrean jemputan. Menunggu diskon ke $${formatCryptoPrice(targetEntryPrice)} (${anchorDesc}) | Invalidation: $${formatCryptoPrice(invalidationPrice)} | Sisa TTL: ${ttlMins}m`,
        symbol
      );
    }

    this.broadcastStatus();
  }

  private async deploySmartMoneyPosition(signal: SmartMoneySignal) {
    const symbol = signal.symbol;
    const smCfg = this.config.smartMoney || this.getDefaultSmartMoneyConfig();
    const isShort = signal.side === 'SHORT';
    const currentPrice = signal.currentPrice;
    const leverage = smCfg.leverage || this.config.leverage || 5;
    const numLayers = Math.max(1, Math.min(50, smCfg.entryLayers || 1));
    const isMicroGrid = numLayers > 3;
    // Evaluasi Volume 24 Jam & Adaptasi Koin Volume Rendah (< 20M USDT)
    const smTickerStats = this.scanner.getTickerStats(symbol);
    const vol24h = smTickerStats?.vol24hUsdt
      || this.smartMoneyScanner.get24hVolume(symbol)
      || signal.vol24hUsdt
      || 0;
    const change24h = smTickerStats?.change24hPct ?? this.smartMoneyScanner.get24hChange(symbol) ?? signal.priceChange24hPct;

    const lowVolEnabled = smCfg.lowVolumeAdaptiveEnabled ?? true;
    const lowVolThreshold = smCfg.lowVolumeThresholdUsdt ?? 20_000_000;
    const lowVolMarginDivisor = Math.max(1, smCfg.lowVolumeMarginDivisor ?? 2);
    const lowVolSlMult = Math.max(1, smCfg.lowVolumeSlMultiplier ?? smCfg.lowVolumeSlTpMultiplier ?? 2.0);
    const lowVolTpMult = Math.max(0.5, smCfg.lowVolumeTpMultiplier ?? 1.0);
    const isLowVolume = lowVolEnabled && vol24h > 0 && vol24h < lowVolThreshold;

    const baseMargin = smCfg.marginUsdt || this.config.grid?.marginPerLayerUsdt || 5.0;
    let totalMargin: number;
    let marginPerLayer: number;
    if (isMicroGrid) {
      // Gaya Leader Binance: marginUsdt adalah modal awal layer pertama (e.g.  -  USDT)
      marginPerLayer = isLowVolume ? (baseMargin / lowVolMarginDivisor) : baseMargin;
      const budgetCap = smCfg.maxTotalMarginPerCoin || (marginPerLayer * numLayers);
      totalMargin = isLowVolume ? (budgetCap / lowVolMarginDivisor) : budgetCap;
    } else {
      totalMargin = isLowVolume ? (baseMargin / lowVolMarginDivisor) : baseMargin;
      marginPerLayer = numLayers > 1 ? totalMargin / numLayers : totalMargin;
    }
    const prec = binanceFutures.getPrecision(symbol);

    let plannedQty = (marginPerLayer * leverage) / currentPrice;
    if (plannedQty * currentPrice < prec.minNotional) {
      plannedQty = (prec.minNotional * 1.05) / currentPrice;
    }
    const qty = parseFloat(binanceFutures.formatQty(symbol, plannedQty));
    const actualMargin = (qty * currentPrice) / leverage;

    // Pengali jarak SL (untuk toleransi wick) dan TP (realistis cepat kena) untuk koin volume rendah
    const slMult = isLowVolume ? lowVolSlMult : 1.0;
    const tpMult = isLowVolume ? lowVolTpMult : 1.0;
    const fallbackTpPct = (smCfg.takeProfitPct || 1.5) * tpMult;
    const fallbackSlPct = (smCfg.stopLossPct || 1.2) * slMult;
    const bufferPct = ((smCfg.structuralSlBufferPct ?? 0.3) / 100) * slMult;
    const atrDynamic = smCfg.atrDynamicSlTpEnabled !== false && (signal.atr || 0) > 0;
    const atrVal = signal.atr || 0;
    const atrSlMult = (smCfg.atrSlMultiplier ?? 1.2) * slMult;
    const atrTpMult = (smCfg.atrTpMultiplier ?? 1.8) * tpMult;
    const effectiveMaxStopLossPct = smCfg.maxStopLossPct ? (smCfg.maxStopLossPct * slMult) : undefined;

    const calcSmLevels = (basePrice: number) => {
      // 1. Take Profit (TP1 & TP2)
      let targetTpRaw: number;
      let targetTp2Raw: number;
      const tp2Pct = (this.config.exit.takeProfit2Pct && this.config.exit.takeProfit2Pct > 0)
        ? this.config.exit.takeProfit2Pct
        : (fallbackTpPct * 2.2);

      if (atrDynamic) {
        const tpDist = atrVal * atrTpMult;
        const tpDist2 = atrVal * (atrTpMult * 2.2);
        targetTpRaw = isShort ? basePrice - tpDist : basePrice + tpDist;
        targetTp2Raw = isShort ? basePrice - tpDist2 : basePrice + tpDist2;
      } else {
        targetTpRaw = isShort
          ? basePrice * (1 - fallbackTpPct / 100)
          : basePrice * (1 + fallbackTpPct / 100);
        targetTp2Raw = isShort
          ? basePrice * (1 - tp2Pct / 100)
          : basePrice * (1 + tp2Pct / 100);
      }
      const tpTarget = parseFloat(binanceFutures.formatPrice(symbol, targetTpRaw));
      const tp2Target = parseFloat(binanceFutures.formatPrice(symbol, targetTp2Raw));

      // 2. Stop Loss Hybrid & Micro-Grid Emergency SL
      let slRaw: number;
      let desc = '';
      if (isMicroGrid) {
        // Gaya Leader Binance: Hard SL diletakkan aman di luar jangkauan layer terakhir + buffer
        const spacingPct = smCfg.layerSpacingPct || 0.8;
        const isProgressive = smCfg.progressiveSpacingEnabled === true;
        const emergencyBuffer = smCfg.gridEmergencySlBufferPct ?? 3.0;
        const totalDistancePct = calculateLayerCumulativeDistancePct(numLayers - 1, spacingPct, isProgressive) + emergencyBuffer;
        slRaw = isShort
          ? basePrice * (1 + totalDistancePct / 100)
          : basePrice * (1 - totalDistancePct / 100);
        desc = `Micro-Grid Emergency SL (${isShort ? '+' : '-'}${totalDistancePct.toFixed(1)}% [${numLayers} Layers${isProgressive ? ' Progressive' : ''} + ${emergencyBuffer}% Buffer])`;
      } else if (smCfg.structuralSlEnabled !== false && signal.whaleAvgEntry && signal.whaleAvgEntry > 0) {
        const staticBuffer = signal.whaleAvgEntry * bufferPct;
        const dynamicBuffer = atrDynamic ? (atrVal * Math.min(1.0, atrSlMult * 0.67)) : 0;
        const effectiveBuffer = Math.max(staticBuffer, dynamicBuffer);
        const maxSlPctAllowed = (effectiveMaxStopLossPct && effectiveMaxStopLossPct > 0)
          ? effectiveMaxStopLossPct
          : Math.max(3.0 * slMult, fallbackSlPct, atrDynamic ? (atrVal * atrSlMult / basePrice) * 100 : 0);

        if (isShort) {
          const structuralLevel = signal.whaleAvgEntry + effectiveBuffer;
          const minSl = basePrice * 1.008;
          const maxSl = basePrice * (1 + maxSlPctAllowed / 100);
          slRaw = Math.max(minSl, Math.min(structuralLevel, maxSl));
          const slPctVal = ((slRaw - basePrice) / basePrice) * 100;
          desc = `Hybrid (Modal $${formatCryptoPrice(signal.whaleAvgEntry)} + Buffer $${formatCryptoPrice(effectiveBuffer)} ➜ SL: +${slPctVal.toFixed(2)}%)`;
        } else {
          const structuralLevel = signal.whaleAvgEntry - effectiveBuffer;
          const minSl = basePrice * 0.992;
          const maxSl = basePrice * (1 - maxSlPctAllowed / 100);
          slRaw = Math.min(minSl, Math.max(structuralLevel, maxSl));
          const slPctVal = ((basePrice - slRaw) / basePrice) * 100;
          desc = `Hybrid (Modal $${formatCryptoPrice(signal.whaleAvgEntry)} - Buffer $${formatCryptoPrice(effectiveBuffer)} ➜ SL: -${slPctVal.toFixed(2)}%)`;
        }
      } else if (atrDynamic) {
        let atrDist = atrVal * atrSlMult;
        let slPctVal = (atrDist / basePrice) * 100;
        const maxSlCap = effectiveMaxStopLossPct;
        if (maxSlCap && maxSlCap > 0 && slPctVal > maxSlCap) {
          atrDist = basePrice * (maxSlCap / 100);
          slPctVal = maxSlCap;
          desc = `ATR Dynamic SL (Capped ${maxSlCap.toFixed(2)}% [Max Limit])`;
        } else {
          desc = `ATR Dynamic SL (±${slPctVal.toFixed(2)}% [${atrSlMult}x ATR])`;
        }
        slRaw = isShort ? basePrice + atrDist : basePrice - atrDist;
      } else {
        slRaw = isShort
          ? basePrice * (1 + fallbackSlPct / 100)
          : basePrice * (1 - fallbackSlPct / 100);
        desc = `Fixed SL -${fallbackSlPct}%`;
      }
      if (isLowVolume) {
        desc += ` [🛡️ Vol < ${(lowVolThreshold / 1e6).toFixed(0)}M: Mgn ÷${lowVolMarginDivisor}, SL ${lowVolSlMult}x, TP ${lowVolTpMult}x]`;
      }
      const slTarget = parseFloat(binanceFutures.formatPrice(symbol, slRaw));

      // 3. BEP Trigger Price
      let bepTrigger: number | undefined = undefined;
      if (smCfg.autoBepEnabled !== false) {
        if (atrDynamic) {
          const bepMult = (smCfg.atrBepTriggerMultiplier ?? 0.6) * tpMult;
          const bepDist = atrVal * bepMult;
          bepTrigger = parseFloat(binanceFutures.formatPrice(
            symbol,
            isShort ? basePrice - bepDist : basePrice + bepDist
          ));
        } else {
          const triggerPct = (fallbackTpPct * 0.4) / 100;
          bepTrigger = parseFloat(binanceFutures.formatPrice(
            symbol,
            isShort ? basePrice * (1 - triggerPct) : basePrice * (1 + triggerPct)
          ));
        }
      }

      return { tpTarget, tp2Target, slTarget, desc, bepTrigger };
    };

    const initialLevels = calcSmLevels(currentPrice);
    const tpPrice = initialLevels.tpTarget;
    const slPrice = initialLevels.slTarget;
    let slLogDesc = initialLevels.desc;

    let realEntryPrice = currentPrice;
    let realQty = qty;
    let liveOrderId: string | undefined = undefined;

    if (this.config.tradingMode === 'LIVE') {
      try {
        if (this.liveAvailableBalance > 0 && this.liveAvailableBalance < actualMargin) {
          logger.log('WARN', `❌ [LIVE MARGIN KURANG] Saldo USDT tersedia ($${this.liveAvailableBalance.toFixed(2)}) tidak cukup untuk margin $${actualMargin.toFixed(2)} USDT.`, symbol);
          return;
        }
        await binanceFutures.setLeverage(symbol, leverage);
        await binanceFutures.setMarginType(symbol, this.config.marginType);
        const orderSide = isShort ? 'SELL' : 'BUY';
        const posSide = isShort ? 'SHORT' : 'LONG';
        const isLimitEntry = (smCfg.entryOrderType ?? 'LIMIT') === 'LIMIT';

        if (isLimitEntry) {
          // Ambil harga orderbook terbaik agar order langsung antre sebagai MAKER (0.02% Fee hemat)
          let entryPriceTarget = currentPrice;
          try {
            const spread = await binanceFutures.getOrderbookSpread(symbol);
            if (spread) {
              if (isShort && spread.askPrice > 0) {
                entryPriceTarget = Math.max(currentPrice, spread.askPrice);
              } else if (!isShort && spread.bidPrice > 0) {
                entryPriceTarget = Math.min(currentPrice, spread.bidPrice);
              }
            }
          } catch {}

          const formattedEntryPrice = parseFloat(binanceFutures.formatPrice(symbol, entryPriceTarget));
          logger.log(
            'INFO',
            `⏳ [LIMIT MAKER ENTRY] Memasang Order Limit Entry ${orderSide} ${symbol} @ $${formatCryptoPrice(formattedEntryPrice)} (Qty: ${qty}) untuk mengamankan tarif murah Maker (0.02%)...`,
            symbol
          );

          const res = await binanceFutures.placeLimitOrder(symbol, orderSide, qty, formattedEntryPrice, false, posSide, 'GTC');
          if (!res || !res.orderId) {
            const errMsg = binanceFutures.lastOrderError || 'Order Limit rejected by Binance';
            logger.log('ERROR', `❌ [LIVE SMART MONEY LIMIT ENTRY GAGAL] ${symbol} limit order rejected: ${errMsg}`, symbol);
            return;
          }

          liveOrderId = String(res.orderId);
          let fillAvg = parseFloat(res.avgPrice || '0');
          let fillExec = parseFloat(res.executedQty || '0');

          // Jika belum terisi seketika, beri toleransi waktu tunggu agar terisi di antrean order book
          if (res.status !== 'FILLED' && fillExec < qty) {
            const maxWaitSec = smCfg.limitWaitSeconds ?? 15;
            const maxAttempts = Math.max(5, Math.ceil((maxWaitSec * 1000) / 750));
            logger.log('INFO', `⏳ [WAITING LIMIT FILL] Menunggu Limit Order #${liveOrderId} terisi di Binance (Maks ${maxWaitSec}s)...`, symbol);

            for (let i = 0; i < maxAttempts; i++) {
              await new Promise((r) => setTimeout(r, 750));
              try {
                const orderStatus = await binanceFutures.getOrder(symbol, liveOrderId);
                if (orderStatus) {
                  fillAvg = parseFloat(orderStatus.avgPrice || '0');
                  fillExec = parseFloat(orderStatus.executedQty || '0');
                  if (orderStatus.status === 'FILLED' || fillExec >= qty) {
                    break;
                  }
                  if (orderStatus.status === 'CANCELED' || orderStatus.status === 'EXPIRED') {
                    break;
                  }
                }
              } catch {}
            }
          }

          // Jika sama sekali tidak terisi dalam batas waktu tunggu: batalkan order limit agar modal aman
          if (fillExec <= 0) {
            await binanceFutures.cancelOrder(symbol, liveOrderId).catch(() => {});
            logger.log(
              'WARN',
              `⚠️ [LIMIT ENTRY TIMEOUT] Order Limit Entry ${symbol} @ $${formatCryptoPrice(formattedEntryPrice)} tidak terisi dalam ${smCfg.limitWaitSeconds ?? 15}s. Order dibatalkan agar modal aman.`,
              symbol
            );
            return;
          }

          realEntryPrice = fillAvg > 0 ? fillAvg : formattedEntryPrice;
          realQty = fillExec;
        } else {
          // Mode MARKET (Taker 0.05%) jika dipilih eksplisit oleh user
          const res = await binanceFutures.openMarketOrder(symbol, orderSide, qty);
          if (!res || !res.orderId) {
            const errMsg = binanceFutures.lastOrderError || 'Order rejected by Binance';
            logger.log('ERROR', `❌ [LIVE SMART MONEY ORDER GAGAL] ${symbol} order rejected: ${errMsg}`, symbol);
            return;
          }
          liveOrderId = String(res.orderId);
          const fillAvg = parseFloat(res.avgPrice || '0');
          const fillExec = parseFloat(res.executedQty || '0');
          const fillCum = parseFloat(res.cumQuote || '0');
          if (fillAvg > 0) {
            realEntryPrice = fillAvg;
          } else if (fillExec > 0 && fillCum > 0) {
            realEntryPrice = fillCum / fillExec;
          }
          if (fillExec > 0) {
            realQty = fillExec;
          }
        }
      } catch (err: any) {
        logger.log('ERROR', `❌ [LIVE SMART MONEY EXCEPTION] ${symbol}: ${err?.message || err}`, symbol);
        return;
      }
    } else {
      const activeMargin = Array.from(this.activePositions.values()).reduce((sum, p) => sum + (p.totalMarginUsed || 0), 0);
      const availableVirtual = Math.max(0, this.virtualBalance - activeMargin);
      if (availableVirtual < actualMargin) {
        logger.log('WARN', `Saldo demo paper tersedia ($${availableVirtual.toFixed(2)}) tidak cukup untuk margin $${actualMargin.toFixed(2)} USDT.`, symbol);
        return;
      }
    }

    const effectiveMargin = (realQty * realEntryPrice) / leverage;

    // Hitung ulang target TP, SL, dan BEP Trigger dengan acuan harga riil eksekusi
    const effectiveLevels = calcSmLevels(realEntryPrice);
    const effectiveTpPrice = effectiveLevels.tpTarget;
    const effectiveTp2Price = effectiveLevels.tp2Target;
    const effectiveSlPrice = effectiveLevels.slTarget;
    slLogDesc = effectiveLevels.desc;
    const effectiveBepTrigger = effectiveLevels.bepTrigger;

    const layer0: GridLayer = {
      layerIndex: 0,
      price: realEntryPrice,
      qty: realQty,
      marginUsdt: effectiveMargin,
      volumeUsdt: parseFloat((realQty * realEntryPrice).toFixed(2)),
      status: 'FILLED',
      filledAt: Date.now(),
      orderId: liveOrderId,
    };
    this.enrichLayerMarketData(symbol, layer0).catch(() => {});

    const layers: GridLayer[] = [layer0];
    const spacingPct = smCfg.layerSpacingPct || 0.8;
    const isProgressive = smCfg.progressiveSpacingEnabled === true;
    let cumulativeMargin = effectiveMargin;
    const maxBudget = smCfg.maxTotalMarginPerCoin || 0;

    for (let i = 1; i < numLayers; i++) {
      if (maxBudget > 0 && cumulativeMargin >= maxBudget) {
        break;
      }
      const distPct = calculateLayerCumulativeDistancePct(i, spacingPct, isProgressive);
      const layerPriceRaw = isShort
        ? realEntryPrice * (1 + distPct / 100)
        : realEntryPrice * (1 - distPct / 100);
      const layerPrice = parseFloat(binanceFutures.formatPrice(symbol, layerPriceRaw));
      // Gaya Leader Binance: Sizing linear bertahap (+10% per layer) dengan batas maksimal (cap 1.5x)
      const mult = smCfg.martingaleMultiplier ?? 1.10;
      const maxCap = smCfg.martingaleMaxCap ?? 1.5;
      const stepGrowth = Math.max(0, mult - 1.0);
      const sizeMultiplier = isMicroGrid ? Math.min(maxCap, 1.0 + (i * stepGrowth)) : 1.0;
      let layerPlanned = ((marginPerLayer * sizeMultiplier) * leverage) / layerPrice;
      if (layerPlanned * layerPrice < prec.minNotional) {
        layerPlanned = (prec.minNotional * 1.05) / layerPrice;
      }
      const layerQty = parseFloat(binanceFutures.formatQty(symbol, layerPlanned));
      const layerMargin = (layerQty * layerPrice) / leverage;
      cumulativeMargin += layerMargin;

      layers.push({
        layerIndex: i,
        price: layerPrice,
        qty: layerQty,
        marginUsdt: layerMargin,
        volumeUsdt: parseFloat((layerQty * layerPrice).toFixed(2)),
        status: 'PENDING',
      });
    }

    if (!signal.btcTrendStatus && !this.getBtcTrendStatus()) {
      await this.updateBtcTrendStatus().catch(() => null);
    }
    const entryBtcSnap = this.snapshotBtcTrend(signal.btcTrendStatus);

    const initialPos: ActivePosition = {
      id: `${symbol}_SM_${Date.now()}`,
      symbol,
      side: signal.side,
      strategyType: 'SMART_MONEY',
      leverage,
      totalQty: realQty,
      avgEntryPrice: realEntryPrice,
      currentPrice: realEntryPrice,
      unrealizedPnl: 0,
      pnlPct: 0,
      peakPnlPct: 0,
      totalMarginUsed: effectiveMargin,
      layers,
      openedAt: Date.now(),
      holdDeadlineAt: Date.now() + (smCfg.maxHoldHours ?? 8) * 3600 * 1000,
      holdRemainingSeconds: (smCfg.maxHoldHours ?? 8) * 3600,
      targetTpPrice: effectiveTpPrice,
      targetTp2Price: effectiveTp2Price,
      partialTpDone: false,
      ladderStepIndex: 0,
      hardSlPrice: effectiveSlPrice,
      status: 'SNIPING',
      trailingTpActive: false,
      highestPrice: realEntryPrice,
      lowestPrice: realEntryPrice,
      slDescription: slLogDesc,
      atr: signal.atr,
      atrPct: signal.atrPct,
      bepTriggerPrice: effectiveBepTrigger,
      isAutoBepDone: false,
      entryReason: signal.reason,
      entryTrend: entryBtcSnap?.trend || 'SIDEWAYS',
      entryBtcPrice: entryBtcSnap?.btcPrice,
      btcTrendStatus: entryBtcSnap,
      fundingRatePct: signal.fundingRatePct,
      rsi15m: signal.rsi15m,
      priceChange24hPct: change24h,
      paramsSnapshot: {
        strategy: 'SMART_MONEY',
        priceChange24hPct: change24h,
        entryReason: signal.reason,
        side: signal.side,
        entryLayers: numLayers,
        layerSpacingPct: spacingPct,
        progressiveSpacingEnabled: isProgressive,
        ladderExitEnabled: smCfg.ladderExitEnabled !== false,
        ladderSteps: smCfg.ladderSteps || 4,
        martingaleMultiplier: smCfg.martingaleMultiplier ?? 1.10,
        martingaleMaxCap: smCfg.martingaleMaxCap ?? 1.5,
        whaleShortRatio: signal.whaleShortRatio,
        whaleLongRatio: signal.whaleLongRatio,
        whaleAvgEntry: signal.whaleAvgEntry,
        whaleDistancePct: signal.whaleDistancePct,
        whaleWinratePct: signal.whaleWinratePct,
        whaleProfitWhales: signal.whaleProfitWhales,
        whaleTotalWhales: signal.whaleTotalWhales,
        whalePositionsUsdt: signal.whalePositionsUsdt,
        retailLongRatio: signal.retailLongRatio,
        retailShortRatio: signal.retailShortRatio,
        takeProfitPct: fallbackTpPct,
        stopLossPct: parseFloat((Math.abs((slPrice - currentPrice) / currentPrice) * 100).toFixed(2)),
        maxStopLossPct: smCfg.maxStopLossPct,
        slDescription: slLogDesc,
        atr: signal.atr,
        atrPct: signal.atrPct,
        bepTriggerPrice: effectiveBepTrigger,
        maxHoldHours: smCfg.maxHoldHours ?? 8,
        atrFilterEnabled: smCfg.atrFilterEnabled !== false,
        atrDynamicSlTpEnabled: atrDynamic,
        autoBepEnabled: smCfg.autoBepEnabled !== false,
        atrBepTriggerMultiplier: smCfg.atrBepTriggerMultiplier ?? 0.6,
        autoBepBufferPct: smCfg.autoBepBufferPct ?? 0.3,
        signalDriver: signal.signalDriver || smCfg.signalDriver || 'SMART_TRADER',
        minWhaleRatio: smCfg.minWhaleRatio ?? 30,
        minWhaleRatioLong: smCfg.minWhaleRatioLong ?? smCfg.minWhaleRatio ?? 10,
        minWhaleRatioShort: smCfg.minWhaleRatioShort ?? smCfg.minWhaleRatio ?? 70,
        smartTraderFilterEnabled: smCfg.smartTraderFilterEnabled !== false,
        smartTraderMinRatio: smCfg.smartTraderMinRatio ?? 30,
        smartTraderLongRatio: signal.smartTraderLongRatio,
        smartTraderShortRatio: signal.smartTraderShortRatio,
        smartTraderLongAvgEntry: signal.smartTraderLongAvgEntry,
        smartTraderShortAvgEntry: signal.smartTraderShortAvgEntry,
        smartTraderAligned: signal.smartTraderAligned,
        structuralSlEnabled: smCfg.structuralSlEnabled !== false,
        structuralSlBufferPct: smCfg.structuralSlBufferPct ?? 0.3,
        whaleDistanceFilterEnabled: smCfg.whaleDistanceFilterEnabled !== false,
        maxWhaleDistancePct: smCfg.maxWhaleDistancePct ?? 1.5,
        whaleHealthFilterEnabled: smCfg.whaleHealthFilterEnabled !== false,
        minWhaleWinratePct: smCfg.minWhaleWinratePct ?? 50,
        maxWhaleAdverseLossPct: smCfg.maxWhaleAdverseLossPct ?? 0.8,
        trailingTpEnabled: smCfg.trailingTpEnabled !== false,
        trailingCallbackPct: smCfg.trailingCallbackPct ?? 0.3,
        tradingMode: this.config.tradingMode,
        marginUsdt: actualMargin,
        leverage,
        signalReason: signal.reason,
        btcTrendStatus: entryBtcSnap,
        btcCondition: this.formatBtcCondition(entryBtcSnap),
        fundingRatePct: signal.fundingRatePct,
        rsi15m: signal.rsi15m,
        maxRsiShort: smCfg.maxRsiShort ?? 65,
        isLowVolumeAdjusted: isLowVolume,
        vol24hUsdt: vol24h,
        lowVolumeThresholdUsdt: lowVolThreshold,
        lowVolumeMarginDivisor: lowVolMarginDivisor,
        lowVolumeSlMultiplier: lowVolSlMult,
        lowVolumeTpMultiplier: lowVolTpMult,
        lowVolumeSlTpMultiplier: lowVolSlMult,
      },
      marketSnapshot: {
        vol24hUsdt: vol24h,
        priceChange24hPct: change24h,
        high24h: smTickerStats?.high24h,
        low24h: smTickerStats?.low24h,
        fundingRatePct: signal.fundingRatePct,
        capturedAt: Date.now(),
      },
    };

    const effectiveDriver = signal.signalDriver || smCfg.signalDriver || 'SMART_TRADER';
    let initialLabel = `🐋 Paus ${signal.side} (${((signal.side === 'LONG' ? signal.whaleLongRatio : signal.whaleShortRatio) * 100).toFixed(0)}%) • Searah`;
    if (effectiveDriver === 'SMART_TRADER') {
      const stSame = ((signal.side === 'LONG' ? signal.smartTraderLongRatio : signal.smartTraderShortRatio) || 0.5) * 100;
      initialLabel = `🧠 Smart Trader ${signal.side} (${stSame.toFixed(0)}%) • Searah`;
    } else if (effectiveDriver === 'DUAL_CONFLUENCE') {
      initialLabel = `🎯 Dual Confluence ${signal.side} • Searah`;
    }

    initialPos.smartMoneyFlowStatus = {
      whaleLongRatio: signal.whaleLongRatio,
      whaleShortRatio: signal.whaleShortRatio,
      whaleLongShortRatio: signal.whaleLongShortRatio || (signal.whaleShortRatio > 0 ? signal.whaleLongRatio / signal.whaleShortRatio : 1),
      retailLongRatio: signal.retailLongRatio,
      retailShortRatio: signal.retailShortRatio,
      whaleAvgEntry: signal.whaleAvgEntry,
      whaleDistancePct: signal.whaleDistancePct,
      whaleWinratePct: signal.whaleWinratePct,
      whaleProfitWhales: signal.whaleProfitWhales,
      whaleTotalWhales: signal.whaleTotalWhales,
      smartTraderLongRatio: signal.smartTraderLongRatio,
      smartTraderShortRatio: signal.smartTraderShortRatio,
      smartTraderLongAvgEntry: signal.smartTraderLongAvgEntry,
      smartTraderShortAvgEntry: signal.smartTraderShortAvgEntry,
      smartTraderAligned: signal.smartTraderAligned,
      aligned: true,
      reversalDetected: false,
      label: initialLabel,
      detail: effectiveDriver === 'SMART_TRADER'
        ? `Smart Trader: ${(((signal.side === 'LONG' ? signal.smartTraderLongRatio : signal.smartTraderShortRatio) || 0.5) * 100).toFixed(0)}% ${signal.side} | Paus: ${(signal.whaleLongRatio * 100).toFixed(0)}% L / ${(signal.whaleShortRatio * 100).toFixed(0)}% S | Ritel: ${(signal.retailLongRatio * 100).toFixed(0)}% L / ${(signal.retailShortRatio * 100).toFixed(0)}% S${signal.whaleAvgEntry ? ` | Modal Paus: $${formatCryptoPrice(signal.whaleAvgEntry)}` : ''}`
        : `Paus: ${(signal.whaleLongRatio * 100).toFixed(0)}% L / ${(signal.whaleShortRatio * 100).toFixed(0)}% S | Smart Trader: ${(((signal.side === 'LONG' ? signal.smartTraderLongRatio : signal.smartTraderShortRatio) || 0.5) * 100).toFixed(0)}% ${signal.side} | Ritel: ${(signal.retailLongRatio * 100).toFixed(0)}% L / ${(signal.retailShortRatio * 100).toFixed(0)}% S${signal.whaleAvgEntry ? ` | Modal Paus: $${formatCryptoPrice(signal.whaleAvgEntry)}` : ''}`,
      updatedAt: Date.now(),
    };

    this.activePositions.set(symbol, initialPos);
    await this.persistState();

    if (this.config.tradingMode === 'LIVE') {
      if (numLayers > 1) {
        await this.deployNextGridLayerInQueue(initialPos);
      }
      if (smCfg.trailingTpEnabled === false) {
        await this.syncLiveTakeProfitOrder(initialPos);
      }
    }

    const volUsdt = (realQty * realEntryPrice).toFixed(2);
    const actualEffectiveTpPct = Math.abs(((effectiveTpPrice - realEntryPrice) / realEntryPrice) * 100).toFixed(2);
    const actualEffectiveSlPct = Math.abs(((effectiveSlPrice - realEntryPrice) / realEntryPrice) * 100).toFixed(2);
    const tpSign = signal.side === 'LONG' ? '+' : '-';
    const slSign = signal.side === 'LONG' ? '-' : '+';
    logger.log(
      'SUCCESS',
      `🎯 [SMART MONEY AUTO-ENTRY] ${symbol} ${signal.side} @ $${formatCryptoPrice(realEntryPrice)} | Layers: ${numLayers}x | Margin Modal: $${effectiveMargin.toFixed(2)} USDT (Total: $${totalMargin.toFixed(2)}) | Volume Order: $${volUsdt} USDT (${leverage}x) | TP: $${formatCryptoPrice(effectiveTpPrice)} (${tpSign}${actualEffectiveTpPct}%) | SL: $${formatCryptoPrice(effectiveSlPrice)} (${slSign}${actualEffectiveSlPct}%, ${slLogDesc})`,
      symbol
    );

    telegram.notifyNewOrder(initialPos, this.config.tradingMode, 0, 0, spacingPct, parseFloat(actualEffectiveTpPct), parseFloat(actualEffectiveSlPct));

    this.broadcastStatus();
  }

  /**
   * Membangun objek SmartMoneyFlowStatus awal dari metrik pre-entry (Wick Sniper SHORT & Anti-Martingale LONG)
   */
  private buildPreEntrySmartMoneyFlowStatus(
    metrics: NonNullable<Awaited<ReturnType<typeof binanceFutures.getFastSmartTraderMetrics>>>,
    targetSide: 'LONG' | 'SHORT',
    minSameSidePct: number = 55,
    livePrice?: number
  ): SmartMoneyFlowStatus {
    const isLong = targetSide === 'LONG';
    const stLong = metrics.smartTraderLongRatio;
    const stShort = metrics.smartTraderShortRatio;
    const stSame = isLong ? stLong : stShort;
    const stOpp = isLong ? stShort : stLong;
    const stSamePct = stSame * 100;
    const stOppPct = stOpp * 100;
    const oppName = isLong ? 'SHORT' : 'LONG';
    const reversalOppFloor = Math.max(0.58, 1 - minSameSidePct / 100);
    const stReversal = minSameSidePct < 42 ? stOpp > reversalOppFloor : stOpp >= 0.58;
    const stAligned = stSamePct >= minSameSidePct && stSame >= 0.52 && !stReversal;

    let label = '';
    if (stReversal) {
      label = `⚠️ Smart Trader Berbalik: ${oppName} (${stOppPct.toFixed(0)}%) • Berlawanan`;
    } else if (stAligned) {
      label = `🧠 Smart Trader ${targetSide} (${stSamePct.toFixed(0)}%) • Searah`;
    } else {
      label = `⚖️ Smart Trader Lemah/Seimbang (${(stLong * 100).toFixed(0)}% L : ${(stShort * 100).toFixed(0)}% S)`;
    }

    const detail = `Smart Trader: ${(stLong * 100).toFixed(0)}% L / ${(stShort * 100).toFixed(0)}% S | Paus: ${(metrics.whaleLongRatio * 100).toFixed(0)}% L / ${(metrics.whaleShortRatio * 100).toFixed(0)}% S | Ritel: ${(metrics.retailLongRatio * 100).toFixed(0)}% L / ${(metrics.retailShortRatio * 100).toFixed(0)}% S`;

    const whaleAvgEntry = isLong ? metrics.whaleLongAvgEntry : undefined;
    let whaleDistancePct: number | undefined;
    if (whaleAvgEntry && whaleAvgEntry > 0 && livePrice && livePrice > 0) {
      whaleDistancePct = isLong
        ? ((livePrice - whaleAvgEntry) / whaleAvgEntry) * 100
        : ((whaleAvgEntry - livePrice) / whaleAvgEntry) * -100;
    }

    return {
      whaleLongRatio: metrics.whaleLongRatio,
      whaleShortRatio: metrics.whaleShortRatio,
      whaleLongShortRatio: metrics.whaleLongShortRatio,
      smartTraderLongRatio: stLong,
      smartTraderShortRatio: stShort,
      smartTraderAligned: stAligned,
      retailLongRatio: metrics.retailLongRatio,
      retailShortRatio: metrics.retailShortRatio,
      whaleAvgEntry,
      whaleDistancePct,
      longWhalePositionsUsdt: metrics.longWhalePositionsUsdt,
      shortWhalePositionsUsdt: metrics.shortWhalePositionsUsdt,
      whaleWinratePct: metrics.longWhaleWinratePct,
      whaleProfitWhales: metrics.longProfitWhales,
      whaleTotalWhales: metrics.longWhales,
      label,
      detail,
      aligned: stAligned,
      reversalDetected: stReversal,
      updatedAt: Date.now(),
    };
  }

  /**
   * Memperbarui analisa aliran Smart Money (Paus) secara real-time untuk seluruh posisi floating.
   * Menandai apakah pergerakan Paus masih searah atau sudah berbalik arah (murni sebagai analisa pengawasan).
   */
  public async updateActivePositionsSmartMoneyFlow() {
    if (this.activePositions.size === 0) return;

    const period = this.config.smartMoney?.period || '5m';
    const now = Date.now();

    for (const pos of this.activePositions.values()) {
      if (pos.status === 'CLOSING' || pos.status === 'CLOSED') continue;

      // Throttle per posisi: maksimal 1x per 15 detik agar hemat kuota REST
      if (pos.smartMoneyFlowStatus && now - pos.smartMoneyFlowStatus.updatedAt < 15_000) {
        continue;
      }

      try {
        const metrics = await binanceFutures.getSmartMoneyMetrics(pos.symbol, period);
        if (!metrics) continue;

        const isLong = pos.side === 'LONG';
        const sameSideRatio = isLong ? metrics.whaleLongRatio : metrics.whaleShortRatio;
        const oppSideRatio = isLong ? metrics.whaleShortRatio : metrics.whaleLongRatio;
        const sameSideName = isLong ? 'LONG' : 'SHORT';
        const oppSideName = isLong ? 'SHORT' : 'LONG';

        const posDriver = pos.paramsSnapshot?.signalDriver || this.config.smartMoney?.signalDriver || 'SMART_TRADER';
        const stSameRatio = isLong ? (metrics.smartTraderLongRatio ?? 0.5) : (metrics.smartTraderShortRatio ?? 0.5);
        const stOppRatio = isLong ? (metrics.smartTraderShortRatio ?? 0.5) : (metrics.smartTraderLongRatio ?? 0.5);
        const stReversal = stOppRatio >= 0.58;
        const stAligned = (stSameRatio || 0) >= 0.52;

        const isDual = posDriver === 'DUAL_CONFLUENCE';
        const isReversal = posDriver === 'SMART_TRADER'
          ? stReversal
          : isDual
          ? (stReversal || oppSideRatio >= 0.58)
          : (oppSideRatio >= 0.58);
        const isAligned = posDriver === 'SMART_TRADER'
          ? stAligned
          : isDual
          ? (stAligned && sameSideRatio >= 0.52)
          : (sameSideRatio >= 0.52);

        let label = '';
        if (posDriver === 'SMART_TRADER') {
          if (stReversal) {
            label = `⚠️ Smart Trader Berbalik: ${oppSideName} (${(stOppRatio * 100).toFixed(0)}%) • Berlawanan`;
          } else if (stAligned) {
            label = `🧠 Smart Trader ${sameSideName} (${(stSameRatio * 100).toFixed(0)}%) • Searah`;
          } else {
            label = `⚖️ Smart Trader Seimbang (${(stSameRatio * 100).toFixed(0)}% : ${(stOppRatio * 100).toFixed(0)}%)`;
          }
        } else if (isDual) {
          if (isReversal) {
            label = `⚠️ Confluence Berbalik: ${oppSideName} • Berlawanan`;
          } else if (isAligned) {
            label = `🎯 Dual Confluence ${sameSideName} (Paus ${(sameSideRatio * 100).toFixed(0)}% + Smart ${(stSameRatio * 100).toFixed(0)}%) • Searah`;
          } else {
            label = `⚖️ Confluence Seimbang (Paus ${(sameSideRatio * 100).toFixed(0)}% / Smart ${(stSameRatio * 100).toFixed(0)}%)`;
          }
        } else if (isReversal) {
          label = `⚠️ Paus Berbalik: ${oppSideName} (${(oppSideRatio * 100).toFixed(0)}%) • Berlawanan`;
        } else if (isAligned) {
          label = `🐋 Paus ${sameSideName} (${(sameSideRatio * 100).toFixed(0)}%) • Searah`;
        } else {
          label = `⚖️ Paus Seimbang (${(sameSideRatio * 100).toFixed(0)}% : ${(oppSideRatio * 100).toFixed(0)}%)`;
        }

        const detail = posDriver === 'SMART_TRADER'
          ? `Smart Trader: ${((metrics.smartTraderLongRatio ?? 0) * 100).toFixed(0)}% L / ${((metrics.smartTraderShortRatio ?? 0) * 100).toFixed(0)}% S | Paus: ${(metrics.whaleLongRatio * 100).toFixed(0)}% L / ${(metrics.whaleShortRatio * 100).toFixed(0)}% S | Ritel: ${(metrics.retailLongRatio * 100).toFixed(0)}% L / ${(metrics.retailShortRatio * 100).toFixed(0)}% S`
          : `Paus: ${(metrics.whaleLongRatio * 100).toFixed(0)}% L / ${(metrics.whaleShortRatio * 100).toFixed(0)}% S | Smart Trader: ${((metrics.smartTraderLongRatio ?? 0) * 100).toFixed(0)}% L / ${((metrics.smartTraderShortRatio ?? 0) * 100).toFixed(0)}% S | Ritel: ${(metrics.retailLongRatio * 100).toFixed(0)}% L / ${(metrics.retailShortRatio * 100).toFixed(0)}% S`;

        const whaleAvgEntry = isLong ? metrics.whaleLongAvgEntry : metrics.whaleShortAvgEntry;
        let whaleDistancePct: number | undefined;
        if (whaleAvgEntry && whaleAvgEntry > 0) {
          whaleDistancePct = isLong
            ? ((pos.currentPrice - whaleAvgEntry) / whaleAvgEntry) * 100
            : ((whaleAvgEntry - pos.currentPrice) / whaleAvgEntry) * -100;
        }

        const sameSideWinrate = isLong ? metrics.longWhaleWinratePct : metrics.shortWhaleWinratePct;
        const sameSideProfit = isLong ? metrics.longProfitWhales : metrics.shortProfitWhales;
        const sameSideTotal = isLong ? metrics.longWhales : metrics.shortWhales;

        pos.smartMoneyFlowStatus = {
          whaleLongRatio: metrics.whaleLongRatio,
          whaleShortRatio: metrics.whaleShortRatio,
          whaleLongShortRatio: metrics.whaleLongShortRatio,
          smartTraderLongRatio: metrics.smartTraderLongRatio,
          smartTraderShortRatio: metrics.smartTraderShortRatio,
          smartTraderLongAvgEntry: metrics.smartTraderLongAvgEntry,
          smartTraderShortAvgEntry: metrics.smartTraderShortAvgEntry,
          smartTraderAligned: stAligned,
          retailLongRatio: metrics.retailLongRatio,
          retailShortRatio: metrics.retailShortRatio,
          whaleAvgEntry,
          whaleDistancePct,
          longWhalePositionsUsdt: metrics.longWhalePositionsUsdt,
          shortWhalePositionsUsdt: metrics.shortWhalePositionsUsdt,
          whaleWinratePct: sameSideWinrate,
          whaleProfitWhales: sameSideProfit,
          whaleTotalWhales: sameSideTotal,
          aligned: isAligned,
          reversalDetected: isReversal,
          label,
          detail: detail + (whaleAvgEntry ? ` | Modal: $${formatCryptoPrice(whaleAvgEntry)} (${(whaleDistancePct || 0) >= 0 ? '+' : ''}${(whaleDistancePct || 0).toFixed(1)}%)` : '') + (sameSideWinrate !== undefined ? ` | Laba: ${sameSideWinrate.toFixed(0)}% (${sameSideProfit ?? 0}/${sameSideTotal ?? 0})` : ''),
          updatedAt: now,
        };

        if (isReversal) {
          // Anti-spam: Hanya kirim notifikasi 1x saat arah pertama kali berbalik, bukan berulang-ulang
          if (pos.lastReversalNotifiedSide !== oppSideName) {
            pos.lastReversalNotifiedSide = oppSideName;
            const revRatio = (posDriver === 'SMART_TRADER' ? stOppRatio : oppSideRatio) * 100;
            telegram.notifyWhaleReversal(
              pos.symbol,
              pos.side,
              oppSideName,
              revRatio,
              pos.currentPrice,
              pos.avgEntryPrice,
              pos.unrealizedPnl || 0,
              pos.pnlPct || 0,
              posDriver === 'SMART_TRADER' ? 'Smart Trader' : isDual ? 'Dual Confluence' : 'Paus'
            );
          }
        } else if (isAligned) {
          // Reset jika aliran kembali searah dengan posisi
          pos.lastReversalNotifiedSide = undefined;
        }
      } catch (err: any) {
        // Silent fail untuk analisa background
      }
    }
  }

  // --- DAILY SNAPSHOT METHODS ---
  public getDailySnapshots(): DailySnapshot[] {
    return this.dailySnapshots;
  }

  public async getCoinPerformance(): Promise<CoinPerformanceRecord[]> {
    const isPaper = this.config.tradingMode === 'PAPER';
    if (db.isConnected) {
      return db.getCoinPerformance(isPaper, this.userId);
    }

    const bySymbol = new Map<string, {
      total: number;
      win: number;
      loss: number;
      pnl: number;
      fee: number;
      best: number;
      worst: number;
      durationSum: number;
      lastTs: number;
    }>();

    for (const t of this.closedTrades) {
      if (t.isPaper !== isPaper) continue;
      const s = t.symbol;
      let rec = bySymbol.get(s);
      if (!rec) {
        rec = {
          total: 0,
          win: 0,
          loss: 0,
          pnl: 0,
          fee: 0,
          best: Number(t.realizedPnl) || 0,
          worst: Number(t.realizedPnl) || 0,
          durationSum: 0,
          lastTs: t.timestamp || 0,
        };
        bySymbol.set(s, rec);
      }
      rec.total++;
      const pnl = Number(t.realizedPnl) || 0;
      rec.pnl += pnl;
      rec.fee += Number(t.fee) || 0;
      if (pnl >= 0) rec.win++; else rec.loss++;
      if (pnl > rec.best) rec.best = pnl;
      if (pnl < rec.worst) rec.worst = pnl;
      rec.durationSum += (t.durationSeconds || 0);
      if (t.timestamp > rec.lastTs) rec.lastTs = t.timestamp;
    }

    const result: CoinPerformanceRecord[] = [];
    for (const [symbol, rec] of bySymbol.entries()) {
      const winRate = rec.total > 0 ? Math.round((rec.win / rec.total) * 1000) / 10 : 0;
      const totalPnl = Math.round(rec.pnl * 100) / 100;
      let recommendation: 'WHITELIST_CANDIDATE' | 'NEUTRAL' | 'BLACKLIST_CANDIDATE' = 'NEUTRAL';
      if (rec.total >= 2 && winRate >= 75 && totalPnl > 0) {
        recommendation = 'WHITELIST_CANDIDATE';
      } else if (rec.total >= 2 && (winRate <= 40 || totalPnl < -2)) {
        recommendation = 'BLACKLIST_CANDIDATE';
      }
      result.push({
        symbol,
        totalTrades: rec.total,
        winTrades: rec.win,
        lossTrades: rec.loss,
        winRate,
        totalPnl,
        totalFee: Math.round(rec.fee * 1000) / 1000,
        bestTrade: Math.round(rec.best * 100) / 100,
        worstTrade: Math.round(rec.worst * 100) / 100,
        avgDurationSeconds: Math.round(rec.durationSum / rec.total),
        lastTradeTimestamp: rec.lastTs,
        recommendation,
      });
    }

    result.sort((a, b) => b.totalPnl - a.totalPnl);
    return result;
  }

  public async initDailySnapshots(): Promise<void> {
    try {
      const mode = this.config.tradingMode === 'PAPER' ? 'PAPER' : 'LIVE';
      if (db.isConnected) {
        const list = await db.getDailySnapshots(30, mode, this.userId);
        this.dailySnapshots = list;
        if (this.userId === 'admin') {
          await this.backfillPastDailySnapshots();
        }
      }
    } catch (e: any) {
      logger.log('WARN', `Gagal inisialisasi daily snapshots: ${e.message}`);
    }
  }

  public async backfillPastDailySnapshots(): Promise<void> {
    if (!db.isConnected) return;
    try {
      const isPaper = this.config.tradingMode === 'PAPER';
      const dates = await db.getTradeDates(isPaper, this.userId);
      if (dates.length === 0) return;
      const todayWib = this.getTodayWibDate();
      const existingDates = new Set(this.dailySnapshots.map((s) => s.date));

      for (const d of dates) {
        // Jangan timpa snapshot hari ini saat backfill historis
        if (d !== todayWib && !existingDates.has(d)) {
          logger.log('INFO', `⏳ [BACKFILL SNAPSHOT] Menghitung snapshot historis untuk tanggal ${d} WIB (${this.userId})...`);
          await this.takeDailySnapshot(d, true);
        }
      }
    } catch (e: any) {
      logger.log('WARN', `Gagal backfill snapshot historis: ${e.message}`);
    }
  }

  public async takeDailySnapshot(targetDateStr: string, manual: boolean = false): Promise<DailySnapshot> {
    const isPaper = this.config.tradingMode === 'PAPER';
    const tradingMode: 'LIVE' | 'PAPER' = isPaper ? 'PAPER' : 'LIVE';
    const id = this.userId === 'admin' ? `${targetDateStr}_${tradingMode}` : `${targetDateStr}_${tradingMode}_${this.userId}`;

    const startTs = new Date(`${targetDateStr}T00:00:00+07:00`).getTime();
    const endTs = new Date(`${targetDateStr}T23:59:59.999+07:00`).getTime();

    let dayTrades: ClosedTrade[] = [];
    if (db.isConnected) {
      dayTrades = await db.getTradesBetween(startTs, endTs, isPaper, this.userId);
    } else {
      dayTrades = this.closedTrades.filter(
        (t) => t.isPaper === isPaper && t.timestamp >= startTs && t.timestamp <= endTs
      );
    }

    const totalTrades = dayTrades.length;
    let winCount = 0;
    let lossCount = 0;
    let dailyPnl = 0;
    let totalFee = 0;
    let grossPnl = 0;
    let bestTradeSymbol: string | undefined;
    let bestTradePnl: number | undefined;
    let worstTradeSymbol: string | undefined;
    let worstTradePnl: number | undefined;

    let wsTrades = 0;
    let wsPnl = 0;
    let smTrades = 0;
    let smPnl = 0;
    let mlTrades = 0;
    let mlPnl = 0;

    for (const t of dayTrades) {
      const pnl = Number(t.realizedPnl) || 0;
      dailyPnl += pnl;
      totalFee += Number(t.fee) || 0;
      grossPnl += t.grossPnl != null ? Number(t.grossPnl) : pnl;

      if (pnl >= 0) {
        winCount++;
      } else {
        lossCount++;
      }

      if (bestTradePnl === undefined || pnl > bestTradePnl) {
        bestTradePnl = pnl;
        bestTradeSymbol = t.symbol;
      }
      if (worstTradePnl === undefined || pnl < worstTradePnl) {
        worstTradePnl = pnl;
        worstTradeSymbol = t.symbol;
      }

      const strat =
        t.strategyType ||
        (t.paramsSnapshot as any)?.strategy ||
        (t.side === 'LONG' ? 'MOMENTUM_LONG' : 'WICK_SNIPER');
      if (strat === 'SMART_MONEY') {
        smTrades++;
        smPnl += pnl;
      } else if (strat === 'MOMENTUM_LONG') {
        mlTrades++;
        mlPnl += pnl;
      } else {
        wsTrades++;
        wsPnl += pnl;
      }
    }

    dailyPnl = Math.round(dailyPnl * 100) / 100;
    totalFee = Math.round(totalFee * 1000) / 1000;
    grossPnl = Math.round(grossPnl * 100) / 100;
    const winRate = totalTrades > 0 ? Math.round((winCount / totalTrades) * 1000) / 10 : 0;

    const currentBalance = isPaper ? this.virtualBalance : this.realBalance;
    const todayWib = this.getTodayWibDate();
    let endingBalance = currentBalance;

    let cumulativePnl = 0;
    if (db.isConnected) {
      const pastTrades = await db.getTradesBetween(0, endTs, isPaper, this.userId);
      cumulativePnl = pastTrades.reduce((acc, t) => acc + (Number(t.realizedPnl) || 0), 0);
      if (targetDateStr !== todayWib) {
        const baseBalance = isPaper
          ? (this.virtualBalance || this.config.paperTrading?.initialVirtualBalance || 500)
          : currentBalance;
        endingBalance = Math.round((baseBalance + cumulativePnl) * 100) / 100;
      }
    } else {
      const pastTrades = this.closedTrades.filter((t) => t.isPaper === isPaper && t.timestamp <= endTs);
      cumulativePnl = pastTrades.reduce((acc, t) => acc + (Number(t.realizedPnl) || 0), 0);
      if (targetDateStr !== todayWib) {
        const baseBalance = isPaper
          ? (this.config.paperTrading?.initialVirtualBalance || 500)
          : currentBalance;
        endingBalance = Math.round((baseBalance + cumulativePnl) * 100) / 100;
      }
    }
    cumulativePnl = Math.round(cumulativePnl * 100) / 100;
    endingBalance = Math.round(endingBalance * 100) / 100;

    const startBalance = Math.max(1, endingBalance - dailyPnl);
    const dailyPnlPct = Math.round((dailyPnl / startBalance) * 10000) / 100;

    const snapshot: DailySnapshot = {
      id,
      userId: this.userId,
      date: targetDateStr,
      tradingMode,
      endingBalance,
      startBalance: Math.round(startBalance * 100) / 100,
      dailyPnl,
      dailyPnlPct,
      cumulativePnl,
      totalTrades,
      winCount,
      lossCount,
      winRate,
      totalFee,
      grossPnl,
      bestTradeSymbol,
      bestTradePnl: bestTradePnl !== undefined ? Math.round(bestTradePnl * 100) / 100 : undefined,
      worstTradeSymbol,
      worstTradePnl: worstTradePnl !== undefined ? Math.round(worstTradePnl * 100) / 100 : undefined,
      spikesDetected: targetDateStr === todayWib ? this.spikesDetectedToday : undefined,
      strategyBreakdown: {
        wickSniperTrades: wsTrades,
        wickSniperPnl: Math.round(wsPnl * 100) / 100,
        smartMoneyTrades: smTrades,
        smartMoneyPnl: Math.round(smPnl * 100) / 100,
        momentumLongTrades: mlTrades,
        momentumLongPnl: Math.round(mlPnl * 100) / 100,
      },
      timestamp: Date.now(),
      createdAt: new Date().toISOString(),
    };

    const existingIdx = this.dailySnapshots.findIndex((s) => s.id === snapshot.id);
    if (existingIdx >= 0) {
      this.dailySnapshots[existingIdx] = snapshot;
    } else {
      this.dailySnapshots.unshift(snapshot);
      this.dailySnapshots.sort((a, b) => b.date.localeCompare(a.date));
      if (this.dailySnapshots.length > 50) this.dailySnapshots.pop();
    }

    if (db.isConnected) {
      await db.saveDailySnapshot(snapshot);
    }

    // Kirim notifikasi Telegram saat reset otomatis tengah malam atau saat user meminta manual (hanya master admin)
    if (!manual && this.userId === 'admin') {
      telegram.notifyDailySummary(snapshot).catch(() => {});
    }

    logger.log(
      'SUCCESS',
      `📸 [SNAPSHOT HARIAN TERSIMPAN] Tanggal: ${targetDateStr} (${tradingMode}) | PnL: ${dailyPnl >= 0 ? '+' : ''}$${dailyPnl} (${winRate}% WR, ${totalTrades} trades) | Saldo: $${endingBalance}`
    );

    this.broadcastStatus();
    return snapshot;
  }
}
