export interface BotConfig {
  tradingMode: 'PAPER' | 'LIVE';
  apiKey: string;
  apiSecret: string;
  isTestnet: boolean;
  leverage: number;
  marginType: 'CROSSED' | 'ISOLATED';
  scanner: {
    enabled: boolean;
    spikeLookbackSeconds: number;
    spikeMinPercent: number;
    volumeSpikeMultiplier: number;
    minPriceUsdt: number;
    maxPriceUsdt: number;
    max24hChangePct?: number; // Batas atas kenaikan 24 jam untuk menghindari monster pump (misal: 35.0, 0 = nonaktif)
    min24hChangePct?: number; // Batas bawah penurunan 24 jam asimetris untuk menghindari koin dump ekstrem / squeeze (misal: -20.0, 0 = nonaktif)
    fundingRateFilterEnabled?: boolean; // Aktifkan filter funding rate untuk Wick Sniper SHORT & Anti-Martingale LONG (default: true)
    minFundingRatePct?: number; // Batas bawah funding rate (%) anti-squeeze (misal: -0.10, 0 = nonaktif)
    maxFundingRatePct?: number; // Batas atas funding rate (%) anti crowded long (misal: 0.10, 0 = nonaktif)
    excludeSymbols: string[];
    cooldownMinutes: number;
    whitelistEnabled?: boolean;
    whitelistSymbols?: string[];
    dynamicWeekendSpikeEnabled?: boolean; // Dynamic spike threshold (2.5% weekend / 2.3% weekday) khusus Anti-Martingale (default: true)
    weekendSpikeMinPercent?: number;      // Threshold weekend (Sabtu 00:00 - Minggu 23:59 WIB, default: 2.5)
    weekdaySpikeMinPercent?: number;      // Threshold weekday (Senin 00:00 - Jumat 23:59 WIB, default: 2.3)
    dataSource?: 'WEBSOCKET' | 'POLLING';
    pollingIntervalMs?: number;
    skipBottomRejectionEnabled?: boolean;
    bottomRejectionMinRangePct?: number;
    bottomRejectionWickRatio?: number;
    upperWickPullbackEnabled?: boolean;
    upperWickPullbackMinPct?: number;
    upperWickPullbackMaxWaitSeconds?: number;
    upperWickCooldownMinutes?: number;
    min24hVolumeUsdt?: number;
    max24hVolumeUsdt?: number;
    blacklistTemporaryHours?: number;
    autoBlacklist?: boolean;
    maxSpreadPct?: number;
    tradeGapFilterEnabled?: boolean;
    maxTradeGapSeconds?: number;
    tradeGapCooldownMinutes?: number;
    minRsi1m?: number;
    minRsiCooldownMinutes?: number;
    maxRsi1m?: number;
    maxRsiCooldownMinutes?: number;
    smartTraderFilterEnabled?: boolean;
    smartTraderMinLongPct?: number;
    smartTraderBlockIfUnavailable?: boolean;
    smartTraderCooldownMinutes?: number;
    minVolRatio?: number;
    minVolRatioCooldownMinutes?: number;
    maxVolRatio?: number;
    maxVolRatioCooldownMinutes?: number;
    emaTrendFilterEnabled?: boolean;
    emaTrendFastPeriod?: number;
    emaTrendSlowPeriod?: number;
    tradeQualityScoringEnabled?: boolean;
    tradeQualityThreshold?: number;
    btcTrendFilterEnabled?: boolean; // Filter tren Makro BTC khusus Wick Sniper (default: false, Wick Sniper memburu wick terlepas dari BTC)
    // Leader Mode: MA Exhaustion Reversal on Top Gainers
    exhaustionModeEnabled?: boolean;       // Mode Exhaustion Reversal (Gaya Leader Binance)
    exhaustionMin24hChangePct?: number;   // Minimal kenaikan 24 jam koin (Top Gainer, default: 30%)
    exhaustionMin24hVolumeUsdt?: number;  // Minimal turnover 24 jam koin (USDT, default: 30_000_000)
    exhaustionTimeframe?: '1m' | '2m' | '3m' | '5m'; // Timeframe candle (default: '2m')
    exhaustionMaPeriod?: number;          // Periode MA (default: 7)
    exhaustionMinDeviationPct?: number;   // Minimal deviasi High di atas MA (%) (default: 6.0%)
    exhaustionMinCandleRangePct?: number; // Minimal rentang candle (High-Low)/Low (%) (default: 5.0%)
    exhaustionMinVolMultiplier?: number;  // Minimal rasio volume candle vs MA Volume (default: 2.0x)
  };
  grid: {
    maxConcurrentCoins: number;
    totalLayers: number;
    layerSpacingPct: number;
    marginPerLayerUsdt: number;
    martingaleMultiplier: number;
    maxTotalMarginPerCoin: number;
    sizingType?: 'GEOMETRIC' | 'ARITHMETIC'; // Tipe pertambahan lot: GEOMETRIC (x multiplier) vs ARITHMETIC (+X% per layer)
    arithmeticStepPct?: number;              // Kenaikan lot bertahap per layer (%, default: 25%)
    maxMarginPerLayerCap?: number;           // Plafon maksimal margin per layer (USDT, default: 55)
    deployAllLayersAtOnce?: boolean;         // Pasang seluruh limit order grid sekaligus ke orderbook (default: false)
    minLayerFillDelaySeconds?: number;       // Jeda minimal (detik) sejak entry L0 sebelum Layer 2+ boleh terisi/dipasang (default: 10, 0 = nonaktif)
  };
  exit: {
    takeProfitPct: number;
    takeProfit2Pct?: number;
    takeProfit3Pct?: number;
    trailingTpEnabled: boolean;
    trailingCallbackPct: number;
    hardStopLossPct: number;
    atrDynamicSlTpEnabled?: boolean;
    atrPeriod?: number;
    atrSlMultiplier?: number;
    atrTpMultiplier?: number;
    atrDeferHardStopBeforeLastLayer?: boolean;
    atrMinLayersToProtect?: number;
    gridEmergencySlBufferPct?: number;
    trailingSlEnabled?: boolean;
    trailingSlMaxReturnRatio?: number;
    trailingSlTiers?: Array<{ filledLayerMin: number; percentOfBase: number }>;
    maxHoldMinutes: number;
    earlyExitMomentumEnabled?: boolean;
    earlyExitMinBullishCandles?: number;
    earlyExitMinRisePct?: number;
    earlyExitCooldownMinutes?: number;
    earlyExitMinLayersPct?: number;
    earlyExitMinLossSlPct?: number;
    hardStopCooldownMinutes?: number;
    partialTpEnabled?: boolean;
    partialTpRatio?: number; // default 0.5 (50%)
    ladderExitEnabled?: boolean; // Cicil keluar bertahap saat retrace profit (Wick Sniper)
    ladderSteps?: number;        // Jumlah tangga cicil keluar (2, 3, 4, 5, 6 tangga; default 4)
    antiMartingaleAutoLadderEnabled?: boolean; // Auto-Ladder Anti-Martingale adaptif berbasis Win Rate 20 trade
    antiMartingaleLadderWrLow?: number;        // Ambang batas bawah WR aktivasi ladder (%, default: 52)
    antiMartingaleLadderWrHigh?: number;       // Ambang batas atas WR deaktivasi ladder (%, default: 60)
    antiMartingaleLadderSteps?: number;        // Jumlah tangga ladder Anti-Martingale (default: 2)
    antiMartingaleLadderTp1Pct?: number;       // Target TP1 & Trigger Kunci BEP Ladder Anti-Martingale (%, 0/kosong = Auto 45% dari Take Profit)
    bepDefenseEnabled?: boolean;
    bepFinalLayerEnabled?: boolean;
    bepMaxLayersTrigger?: number;
    bepFastFillEnabled?: boolean;
    bepFastFillSeconds?: number;
    bepFastFillMinLayers?: number;
    bepBufferPct?: number;
    bepCooldownMinutes?: number;
    extendHoldOnRedCandleEnabled?: boolean;
    extendHoldSeconds?: number;
    maxHoldExtensions?: number;
    lowVolumeAdaptiveEnabled?: boolean;
    lowVolumeThresholdUsdt?: number;
    lowVolumeMarginDivisor?: number;
    lowVolumeSlTpMultiplier?: number;
    lowVolumeSlMultiplier?: number;
    lowVolumeTpMultiplier?: number;
    portfolioTpEnabled?: boolean;
    portfolioTpTargetPct?: number; // Target floating profit seluruh koin (%) (default: 10.0%)
    portfolioTpMinProfitPct?: number; // Minimal profit pergerakan harga koin yang ditutup (%) (default: 0.5%)
    trendShiftExitEnabled?: boolean; // Tutup segera saat trend bergeser (default: true)
    trendShiftWickSniperEnabled?: boolean; // Apakah Regime Shift Exit berlaku untuk Wick Sniper (default: false, khusus Smart Money)
    trendShiftMinProfitPct?: number; // Minimal profit pergerakan harga saat trend bergeser (%) (default: 0.5%)
    trendShiftCloseOnLoss?: boolean; // Tutup posisi rugi (Cut Loss Darurat) saat tren BTC bergeser berlawanan (default: true)
    trendShiftBtcDeltaPct?: number; // Toleransi pergeseran/penurunan BTC (%) untuk trigger cut loss darurat (default: 0.5%)
    trendShiftCooldownMinutes?: number; // Jeda (Cooldown) pasca Macro Cut-Loss sebelum membuka posisi baru pada arah yang sama (menit) (default: 45)
  };
  paperTrading: {
    initialVirtualBalance: number;
  };
  risk?: {
    maxDailyLossUsdt?: number;
    minSafetyBalanceUsdt?: number;
  };
  telegram?: {
    enabled?: boolean;
    botToken?: string;
    chatId?: string;
    notifyOnNewOrder?: boolean;
    notifyOnLayerFill?: boolean;
    notifyOnClose?: boolean;
    notifyOnEmergency?: boolean;
    notifyOnAutoBlacklist?: boolean;
    notifyOnReversal?: boolean;
    heartbeatIntervalHours?: number;
  };
  triggerStrategy?: 'WICK_SNIPER' | 'WICK_SNIPER_ANTI_MARTINGALE' | 'SMART_MONEY' | 'HYBRID';
  smartMoney?: SmartMoneyConfig;
  momentumLong?: MomentumLongConfig;
  schedule?: TradingScheduleConfig;
  security?: {
    password?: string;
  };
  server: {
    port: number;
  };
}

export interface TradingScheduleConfig {
  enabled: boolean;
  blockWeekends: boolean;
  fridayCutoffTime: string; // e.g. '23:00' Batas akhir Jumat malam sesi AS
  sundayNightOpen: boolean; // Izinkan re-open Minggu malam (default: false)
  sundayNightStartTime: string; // '22:00'
  primeTime1Enabled: boolean;
  primeTime1Start: string; // '14:30'
  primeTime1End: string;   // '17:00'
  primeTime1Name: string;  // 'Prime Time 1 (Sore - Sesi London)'
  primeTime2Enabled: boolean;
  primeTime2Start: string; // '19:30'
  primeTime2End: string;   // '23:30'
  primeTime2Name: string;  // 'Prime Time 2 (Malam - Utama NY Open)'
  primeTime3Enabled: boolean;
  primeTime3Start: string; // '07:00'
  primeTime3End: string;   // '09:30'
  primeTime3Name: string;  // 'Prime Time 3 (Pagi - Sesi Asia)'
}

export interface ScheduleStatus {
  enabled: boolean;
  inWindow: boolean;
  currentWibTime: string;
  currentDayWib: string;
  activeSessionName?: string;
  nextSessionText?: string;
  reason?: string;
}


export interface SmartMoneyConfig {
  enabled: boolean;
  mode: 'STANDALONE' | 'FILTER_ONLY';
  direction: 'BOTH' | 'SHORT_ONLY' | 'LONG_ONLY';
  period: '5m' | '15m' | '1h';
  thresholdShortRatio: number; // e.g. 0.60 (Whale short >= 60%)
  thresholdLongRatio: number;  // e.g. 0.60 (Whale long >= 60%)
  retailTrapFilter: boolean;   // Konfirmasi retail di sisi berlawanan (global/legacy fallback)
  retailTrapFilterShort?: boolean; // Khusus konfirmasi retail trap untuk SHORT (Retail wajib Long >= threshold)
  retailTrapFilterLong?: boolean;  // Khusus konfirmasi retail trap untuk LONG (Retail wajib Short >= threshold)
  retailTrapThresholdShort?: number; // Ambang minimal rasio retail Long untuk trigger Short (%, default: 50%)
  retailTrapThresholdLong?: number;  // Ambang minimal rasio retail Short untuk trigger Long (%, default: 50%)
  rsiFilterEnabled?: boolean;  // Filter RSI Anti-Pucuk/Lembah
  minRsiShort?: number;        // Batas minimal RSI untuk Short (e.g. 48)
  maxRsiShort?: number;        // Batas maksimal RSI untuk Short (e.g. 65 - Anti-Parabolic Pump/Squeeze)
  maxRsiLong?: number;         // Batas maksimal RSI untuk Long (e.g. 62)
  fundingRateFilterEnabled?: boolean; // Filter Funding Rate (Anti-Negative Funding Squeeze)
  minFundingRatePct?: number;         // Ambang batas minimal funding rate untuk Short (%, default -0.02%)
  maxFundingRatePct?: number;         // Ambang batas maksimal funding rate untuk Long (%, default +0.10%)
  whaleDistanceFilterEnabled?: boolean; // Filter Jarak Modal Paus (Anti-FOMO)
  maxWhaleDistancePct?: number;         // Maksimal toleransi jarak harga dari modal paus (%, default 1.5%)
  whaleHealthFilterEnabled?: boolean;   // Filter Kesehatan Paus: Hanya ikuti paus yang sehat/meraih laba (Anti-Nyangkut)
  minWhaleWinratePct?: number;          // Minimal % paus meraih laba (%, default 50%)
  maxWhaleAdverseLossPct?: number;      // Maksimal batas harga menembus modal paus ke arah rugi (%, default 0.8%)
  pullbackConfirmationEnabled?: boolean; // Menunggu pantulan/diskon sebelum eksekusi
  pullbackMinPct: number;      // Pullback minimal sebelum eksekusi (%)
  pullbackMaxWaitSeconds: number; // Batas tunggu konfirmasi pullback (detik)
  executionMode?: 'DIRECT_MARKET' | 'TWO_STAGE_PULLBACK'; // Mode eksekusi sinyal (default: 'TWO_STAGE_PULLBACK')
  pullbackTargetAnchor?: 'WHALE_VWAP_OR_ATR' | 'WHALE_ONLY' | 'ATR_ONLY' | 'PERCENT_ONLY'; // Patokan target diskon
  whaleMaxPremiumPct?: number; // Toleransi jemputan di dekat modal paus (%, default: 0.15%)
  atrPullbackMultiplier?: number; // Pengali ATR 15m untuk jarak diskon jika patokan ATR digunakan (default: 0.4x)
  reboundThresholdPct?: number; // Konfirmasi pantulan anti-pisau jatuh sebelum eksekusi (%, default: 0.15%)
  reboundThresholdShortPct?: number; // Konfirmasi rejeksi pantulan khusus SHORT (%, default: sama dengan reboundThresholdPct)
  signalTtlMinutes?: number; // Batas waktu tunggu diskon sebelum sinyal expired (menit, default: 30)
  invalidationThresholdPct?: number; // Toleransi jebol di bawah modal paus sebelum sinyal dibatalkan (%, default: 1.2%)
  entryLayers: number;         // 1 = Single Sniper, 2-3 = Light DCA, 5-30 = Micro-Grid DCA (Gaya Leader Binance)
  layerSpacingPct: number;     // Jarak antar layer jika entryLayers > 1 (%)
  progressiveSpacingEnabled?: boolean; // Jarak antar-layer melebar bertahap (L1-2 rapat, L3-4 sedang, L5+ lebar)
  maxTotalMarginPerCoin?: number; // Batas akumulasi modal maksimal per koin untuk Micro-Grid DCA (USDT, e.g. 35, 50, 100)
  gridEmergencySlBufferPct?: number; // Buffer darurat di luar jangkauan layer terakhir untuk Hard SL (%) (default: 3.0%)
  ladderExitEnabled?: boolean; // Cicil keluar bertahap saat retrace profit (default true jika entryLayers > 1)
  ladderSteps?: number;        // Jumlah tangga cicil keluar (2, 3, 4, 5 tangga; default 4)
  martingaleMultiplier?: number; // Pengali ukuran per layer (1.0 = Flat, 1.1 = +10% per layer gaya Leader Binance)
  martingaleMaxCap?: number;     // Batas pengali maksimal ukuran per layer (default: 1.5x)
  min24hRangeFilterEnabled?: boolean; // Filter rentang ayunan harian (High-Low Range)
  min24hRangePct?: number;           // Batas minimal rentang ayunan 24 jam (%, default: 12.0%)
  min24hChangeFilterEnabled?: boolean;// Filter batas minimal % pergerakan harga 24 jam
  min24hChangePct?: number;          // Batas minimal perubahan harga 24 jam (%, default: 7.0%)
  rvolFilterEnabled?: boolean;       // Filter lonjakan volume terkini (Relative Volume / RVOL)
  minRvolMultiplier?: number;        // Pengali volume 15m terkini vs rata-rata (default: 1.5x)
  marginUsdt?: number;         // Modal margin per posisi (USDT)
  leverage?: number;           // Leverage
  takeProfitPct?: number;      // Take Profit (%)
  trailingTpEnabled?: boolean; // Trailing Take Profit
  trailingCallbackPct?: number;// Trailing callback (%)
  stopLossPct?: number;        // Hard Stop Loss (%)
  structuralSlEnabled?: boolean; // Dynamic Stop Loss di atas/bawah modal paus
  structuralSlBufferPct?: number; // Buffer toleransi SL terhadap modal paus (%, default 0.3%)
  cooldownMinutes: number;     // Cooldown antar trade simbol yang sama
  maxConcurrentPositions?: number; // Maksimal koin/posisi aktif bersamaan untuk Smart Money
  scanIntervalSeconds?: number;// Interval pengecekan rasio pasar
  maxHoldHours?: number;       // Batas waktu hold posisi sebelum timeout paksa exit demi hindari funding fee drain (default: 8 jam, 0 = nonaktif)
  atrFilterEnabled?: boolean;  // Filter ATR Volatilitas (Anti-Koin Tidur/Sideways & Anti-Ekstrem)
  atrTimeframe?: '15m' | '1h'; // Timeframe kalkulasi ATR (default: '15m')
  atrPeriod?: number;          // Periode standar ATR (default: 14)
  minAtrPct?: number;          // Minimal % ATR terhadap harga (default: 0.8%)
  maxAtrPct?: number;          // Maksimal % ATR terhadap harga (default: 3.0%)
  atrDynamicSlTpEnabled?: boolean; // TP/SL Dinamis berbasis ATR
  atrSlMultiplier?: number;    // Pengali ATR untuk SL (default: 1.2x)
  maxStopLossPct?: number;     // Batas atas maksimal Stop Loss (%) agar tidak melebar berlebihan saat volatilitas tinggi (default: 2.5%)
  atrTpMultiplier?: number;    // Pengali ATR untuk TP (default: 1.8x)
  autoBepEnabled?: boolean;    // Auto pindah SL ke BEP (impas) saat posisi mencapai target profit awal
  atrBepTriggerMultiplier?: number; // Pengali ATR untuk memicu Auto-BEP (default: 1.0x)
  autoBepBufferPct?: number;   // Buffer profit di atas/bawah entry saat Auto-BEP aktif (%, default: 0.3%)
  signalDriver?: 'SMART_TRADER' | 'WHALE' | 'DUAL_CONFLUENCE'; // Pengemudi utama sinyal (default: 'SMART_TRADER')
  minWhaleRatio?: number;      // Ambang minimal rasio Paus saat mode SMART_TRADER (%, legacy fallback default: 30%)
  minWhaleRatioLong?: number;  // Ambang minimal rasio Paus untuk sinyal LONG saat mode SMART_TRADER (%, default: 30%)
  minWhaleRatioShort?: number; // Ambang minimal rasio Paus untuk sinyal SHORT saat mode SMART_TRADER (%, default: 30%)
  smartTraderFilterEnabled?: boolean; // Filter konfluensi: Wajib searah dengan Smart Trader (Top Accounts)
  smartTraderMinRatio?: number;      // Ambang minimal rasio Smart Trader (%, default: 50%)
  entryOrderType?: 'LIMIT' | 'MARKET'; // Tipe order entry: LIMIT (Maker 0.02% murah) vs MARKET (Taker 0.05%)
  limitWaitSeconds?: number;   // Batas waktu tunggu fill order limit sebelum dibatalkan (default: 15 detik)
  emaFilterEnabled?: boolean;  // Filter Konfirmasi Tren EMA (e.g. EMA 50 15m)
  emaTimeframe?: '5m' | '15m' | '1h'; // Timeframe EMA (default: '15m')
  emaPeriod?: number;          // Periode EMA (default: 50)
  minEmaDistancePct?: number;  // Batas toleransi jarak minimal harga dari EMA (%) (Anti-Whipsaw/Noise dekat garis EMA, default: 1.0%)
  maxEmaDistancePct?: number;  // Batas toleransi jarak maksimal harga dari EMA (%) (Anti-Pucuk/Lembah, default: 5.0%)
  btcTrendFilterEnabled?: boolean; // Filter Arah Tren Macro BTC (Anti-Dump & Anti-Pump Market Wide)
  btcTrendTimeframe?: '15m' | '1h' | '4h'; // Timeframe tren BTC (default: '1h')
  btcTrendEmaPeriod?: number;  // Periode EMA BTC (default: 50)
  btcDropThresholdPct?: number; // Ambang flash dump/surge BTC (%) (default: 1.0%)
  btcTrendDeadbandPct?: number; // Ambang batas zona netral/sideways di sekitar EMA (%) (default: 0.25%)
  btcTrendInheritSideways?: boolean; // Jika sideways, warisi arah tren sebelumnya (bearish->sideways: short only jika < EMA, bullish->sideways: long only jika > EMA) (default: true)
  lowVolumeAdaptiveEnabled?: boolean; // Adaptasi otomatis koin bervolume rendah (< 20M)
  lowVolumeThresholdUsdt?: number;    // Ambang batas volume 24 jam koin rendah (USDT, default: 20_000_000)
  lowVolumeMarginDivisor?: number;    // Pembagi margin untuk koin bervolume rendah (default: 2, margin dibagi 2)
  lowVolumeSlTpMultiplier?: number;   // Legacy: Pengali jarak SL & TP
  lowVolumeSlMultiplier?: number;     // Pengali jarak SL untuk koin bervolume rendah (default: 2.0x)
  lowVolumeTpMultiplier?: number;     // Pengali jarak TP untuk koin bervolume rendah (default: 1.0x)
}

export interface BtcTrendSnapshot {
  btcPrice: number;
  ema: number;
  trend: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
  priorTrend?: 'BULLISH' | 'BEARISH' | 'NONE';
  changePct?: number;
  diffUsdt?: number;
  diffPct?: number;
  timeframe?: string;
  period?: number;
  isFlashDump?: boolean;
  isFlashSurge?: boolean;
}

export interface BtcTrendStatus extends BtcTrendSnapshot {
  changePct: number;
  isFlashDump: boolean;
  isFlashSurge: boolean;
  canLong: boolean;
  canShort: boolean;
  reason: string;
  deadbandPct?: number;
  inheritSidewaysTrend?: boolean;
  updatedAt?: number;
}

export interface PendingSignalWatchlistItem {
  id: string;
  symbol: string;
  side: 'SHORT' | 'LONG';
  signalDriver?: string;
  signalPrice: number;
  whaleAvgEntry?: number;
  atr?: number;
  targetEntryPrice: number;
  invalidationPrice: number;
  status: 'WAITING_DISCOUNT' | 'ARMED' | 'TRIGGERED' | 'EXPIRED' | 'INVALIDATED';
  lowestPrice?: number;
  highestPrice?: number;
  currentPrice: number;
  currentReboundPct?: number;
  targetReboundPct: number;
  createdAt: number;
  expiresAt: number;
  armedAt?: number;
  reason: string;
  anchorType: 'WHALE_VWAP' | 'ATR_OFFSET' | 'PERCENT';
  signal: SmartMoneySignal;
}

export interface SmartMoneySignal {
  id: string;
  symbol: string;
  side: 'SHORT' | 'LONG';
  signalDriver?: 'SMART_TRADER' | 'WHALE' | 'DUAL_CONFLUENCE';
  currentPrice: number;
  triggerPrice: number;
  whaleLongRatio: number;
  whaleShortRatio: number;
  whaleLongShortRatio: number;
  retailLongRatio: number;
  retailShortRatio: number;
  whaleAvgEntry?: number;
  whaleDistancePct?: number;
  whalePositionsUsdt?: number;
  whaleWinratePct?: number;
  whaleProfitWhales?: number;
  whaleTotalWhales?: number;
  smartTraderLongRatio?: number;
  smartTraderShortRatio?: number;
  smartTraderLongAvgEntry?: number;
  smartTraderShortAvgEntry?: number;
  smartTraderAligned?: boolean;
  atr?: number;
  atrPct?: number;
  btcTrendStatus?: BtcTrendSnapshot;
  rsi15m?: number;
  fundingRatePct?: number;
  vol24hUsdt?: number;
  priceChange24hPct?: number;
  timestamp: number;
  status: 'PENDING' | 'EXECUTING' | 'SKIPPED' | 'COOLING_DOWN';
  reason?: string;
}

export interface SymbolAnalysisResult {
  symbol: string;
  found: boolean;
  message?: string;
  price?: number;
  priceChange24hPct?: number;
  vol24hUsdt?: number;
  high24h?: number;
  low24h?: number;
  fundingRatePct?: number;
  metrics?: {
    smartTraderLongRatio: number;
    smartTraderShortRatio: number;
    smartTraderLongShortRatio: number;
    smartTraderLongAvgEntry?: number;
    smartTraderShortAvgEntry?: number;
    whaleLongRatio: number;
    whaleShortRatio: number;
    whaleLongShortRatio: number;
    whaleLongAvgEntry?: number;
    whaleShortAvgEntry?: number;
    retailLongRatio: number;
    retailShortRatio: number;
    longWhaleWinratePct?: number;
    shortWhaleWinratePct?: number;
    longWhales?: number;
    shortWhales?: number;
    longWhalePositionsUsdt?: number;
    shortWhalePositionsUsdt?: number;
  };
  bias: {
    side: 'STRONG_LONG' | 'LONG' | 'NEUTRAL' | 'SHORT' | 'STRONG_SHORT' | 'DIVERGENT';
    label: string;
    description: string;
    smartTraderScore: number;
    whaleScore: number;
    retailScore: number;
    overallScore: number;
  };
  botSimulation: {
    eligible: boolean;
    simulatedSide: 'LONG' | 'SHORT' | 'NONE';
    checks: {
      name: string;
      passed: boolean;
      detail: string;
    }[];
    summary: string;
  };
  btcTrend?: {
    price: number;
    trend: string;
    priorTrend?: string;
    diffPct?: number;
    canLong: boolean;
    canShort: boolean;
  };
  analyzedAt: number;
}

export interface MomentumLongConfig {
  enabled: boolean;
  minSurgePct?: number;
  minVolRatio?: number;
  maxRsiFilterEnabled?: boolean;
  maxRsi1m?: number;
  maxFundingRatePct?: number;
  marginUsdt?: number;
  leverage?: number;
  takeProfitPct?: number;
  trailingTpEnabled?: boolean;
  trailingActivationPct?: number;
  trailingCallbackPct?: number;
  stopLossPct?: number;
  maxHoldMinutes?: number;
  cooldownMinutes?: number;
}

export interface TickerSnapshot {
  symbol: string;
  price: number;
  time: number;
}

export interface PlannedSimLayer {
  layerIndex: number;
  price: number;
  marginUsdt: number;
  qty: number;
  filled: boolean;
}

export interface SpikeSimResult {
  hypotheticalEntryPrice: number;
  targetTpPrice: number;
  hardSlPrice: number;
  side: 'SHORT' | 'LONG';
  highestPrice: number;
  lowestPrice: number;
  highestDiffPct: number;
  lowestDiffPct: number;
  outcome: 'SAVED_SL' | 'MISSED_TP' | 'TIMEOUT' | 'TRACKING';
  simulatedPnlPct: number;
  durationMinutes: number;
  maxHoldMinutes?: number;
  isComplete: boolean;
  updatedAt: number;
  layersFilled?: number;
  totalLayers?: number;
  avgEntryPrice?: number;
  simulatedMarginUsed?: number;
  simulatedRealizedPnl?: number;
  plannedLayers?: PlannedSimLayer[];
  leverage?: number;
  priceMovePct?: number;
  isBepTriggered?: boolean;
}

export interface SpikeFilterCheck {
  key: string;
  label: string;
  enabled: boolean;
  passed: boolean;
  skippedCheck?: boolean;
  actual: string;
  threshold: string;
  reason?: string;
}

export interface SpikeAlert {
  id: string;
  userId?: string;
  symbol: string;
  startPrice: number;
  currentPrice: number;
  surgePct: number;
  lookbackSeconds: number;
  timestamp: number;
  status: 'PENDING' | 'EXECUTING' | 'SKIPPED' | 'COOLING_DOWN';
  skipReason?: string;
  paramsSnapshot?: Record<string, any>;
  simResult?: SpikeSimResult;
  isExhaustion?: boolean;
  exhaustionDetail?: string;
  priceChange24hPct?: number;
}

export interface MarketSnapshot {
  rsi1m?: number;
  vol1mUsdt?: number;
  avgVol1mUsdt?: number;
  volRatio?: number;
  vol24hUsdt?: number;
  priceChange24hPct?: number;
  surgePct?: number;
  lookbackSeconds?: number;
  fundingRatePct?: number;
  openInterestUsdt?: number;
  high24h?: number;
  low24h?: number;
  capturedAt?: number;
}

export interface GridLayer {
  layerIndex: number;
  orderId?: string;
  price: number;
  qty: number;
  marginUsdt: number;
  volumeUsdt?: number;
  vol24hUsdt?: number;
  marketVolume1mUsdt?: number;
  rsi?: number;
  ema?: number;
  emaRelation?: 'ABOVE' | 'BELOW';
  emaDesc?: string;
  status: 'PENDING' | 'FILLED' | 'CANCELLED';
  filledAt?: number;
}

export interface ActivePosition {
  id: string;
  userId?: string;
  symbol: string;
  side: 'SHORT' | 'LONG';
  strategyType?: 'WICK_SNIPER' | 'WICK_SNIPER_ANTI_MARTINGALE' | 'MOMENTUM_LONG' | 'SMART_MONEY' | 'EXHAUSTION_SNIPER';
  leverage: number;
  totalQty: number;
  avgEntryPrice: number;
  currentPrice: number;
  unrealizedPnl: number;
  pnlPct: number;
  peakPnlPct: number;
  maxAdversePnlPct?: number;
  totalMarginUsed: number;
  layers: GridLayer[];
  openedAt: number;
  holdDeadlineAt?: number;
  holdRemainingSeconds?: number;
  holdAction?: 'WATCH' | 'CLOSE_NOW';
  extendedHoldMs?: number;
  extensionCount?: number;
  lastExtensionAt?: number;
  candle1mStatus?: 'RED' | 'GREEN' | 'UNKNOWN';
  targetTpPrice: number;
  targetTp2Price?: number;
  hardSlPrice: number;
  breakEvenPrice?: number;
  status: 'SNIPING' | 'HOLDING' | 'CLOSING' | 'CLOSED';
  partialTpDone?: boolean;
  partialRealizedPnl?: number;
  partialExitPrice?: number;
  isBepDefenseActive?: boolean;
  bepDefenseReason?: string;
  trailingTpActive?: boolean;
  isLadderActive?: boolean;    // Mode Ladder Unwinding aktif untuk posisi ini
  totalLadderSteps?: number;   // Jumlah total tangga ladder
  ladderStepIndex?: number;    // Tangga cicil keluar terakhir yang berhasil dieksekusi (0 = belum, 1 = tangga 1, dst.)
  ladderInitialQty?: number;   // Kuantitas posisi saat ladder unwinding pertama kali dimulai
  lastLadderStepAt?: number;   // Timestamp eksekusi tangga terakhir
  ladderBepPendingSince?: number; // Timestamp saat harga pertama kali menembus level ladder BEP (anti-wick debounce)
  lowestPrice?: number; // Harga terendah yang pernah dicapai koin selama posisi dibuka (ATL Posisi)
  highestPrice?: number; // Harga tertinggi yang pernah dicapai koin selama posisi dibuka (ATH Posisi)
  trailingRunnerPrice?: number; // Acuan harga ekstrem saat trailing runner aktif
  tpOrderId?: string;
  tp2OrderId?: string;
  lastTpOrderId?: string;
  lastTpAttempt?: number;
  paramsSnapshot?: Record<string, any>;
  marketSnapshot?: MarketSnapshot;
  slDescription?: string;
  smartMoneyFlowStatus?: SmartMoneyFlowStatus;
  atr?: number;
  atrPct?: number;
  bepTriggerPrice?: number;
  isAutoBepDone?: boolean;
  entryReason?: string;
  lastReversalNotifiedSide?: 'LONG' | 'SHORT';
  btcTrendStatus?: BtcTrendSnapshot;
  fundingRatePct?: number;
  rsi15m?: number;
  entryTrend?: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
  entryBtcPrice?: number;
  priceChange24hPct?: number; // Perubahan harga 24 jam saat entry (%)
  isExhaustion?: boolean;
  exhaustionDetail?: string;
}

export interface SmartMoneyFlowStatus {
  whaleLongRatio: number;
  whaleShortRatio: number;
  whaleLongShortRatio: number;
  retailLongRatio?: number;
  retailShortRatio?: number;
  whaleAvgEntry?: number;
  whaleDistancePct?: number;
  longWhalePositionsUsdt?: number;
  shortWhalePositionsUsdt?: number;
  whaleWinratePct?: number;
  whaleProfitWhales?: number;
  whaleTotalWhales?: number;
  smartTraderLongRatio?: number;
  smartTraderShortRatio?: number;
  smartTraderLongAvgEntry?: number;
  smartTraderShortAvgEntry?: number;
  smartTraderAligned?: boolean;
  aligned: boolean;
  reversalDetected: boolean;
  label: string;
  detail?: string;
  updatedAt: number;
}

export interface PostExitSnapshot {
  highestPrice: number;
  lowestPrice: number;
  highestDiffPct: number;
  lowestDiffPct: number;
  minutesTracked: number;
  isComplete: boolean;
  updatedAt: number;
}

export interface DailySnapshot {
  id: string; // e.g. "2026-11-16_PAPER" or "2026-11-16_LIVE"
  userId?: string;
  date: string; // "YYYY-MM-DD" in WIB
  tradingMode: 'LIVE' | 'PAPER';
  endingBalance: number;
  startBalance?: number;
  dailyPnl: number;
  dailyPnlPct: number;
  cumulativePnl: number;
  totalTrades: number;
  winCount: number;
  lossCount: number;
  winRate: number;
  totalFee?: number;
  grossPnl?: number;
  bestTradeSymbol?: string;
  bestTradePnl?: number;
  worstTradeSymbol?: string;
  worstTradePnl?: number;
  spikesDetected?: number;
  strategyBreakdown?: {
    wickSniperTrades?: number;
    wickSniperPnl?: number;
    smartMoneyTrades?: number;
    smartMoneyPnl?: number;
    momentumLongTrades?: number;
    momentumLongPnl?: number;
  };
  details?: Record<string, any>;
  timestamp: number;
  createdAt: string;
}

export interface CoinPerformanceRecord {
  symbol: string;
  totalTrades: number;
  winTrades: number;
  lossTrades: number;
  winRate: number;
  totalPnl: number;
  totalFee: number;
  bestTrade: number;
  worstTrade: number;
  avgDurationSeconds: number;
  lastTradeTimestamp: number;
  recommendation: 'WHITELIST_CANDIDATE' | 'NEUTRAL' | 'BLACKLIST_CANDIDATE';
}

export interface ClosedTrade {
  id: string;
  userId?: string;
  symbol: string;
  side: 'SHORT' | 'LONG';
  strategyType?: 'WICK_SNIPER' | 'WICK_SNIPER_ANTI_MARTINGALE' | 'MOMENTUM_LONG' | 'SMART_MONEY' | 'EXHAUSTION_SNIPER';
  entryPrice: number;
  exitPrice: number;
  qty: number;
  marginUsed: number;
  realizedPnl: number;
  grossPnl?: number;
  fee?: number;
  pnlPct: number;
  durationSeconds: number;
  exitReason: 'TAKE_PROFIT' | 'TRAILING_TP' | 'HARD_STOP_LOSS' | 'FEE_LOSS_EXIT' | 'TIME_LIMIT_EXIT' | 'EARLY_MOMENTUM_EXIT' | 'BEP_DEFENSE' | 'LADDER_BEP' | 'LADDER_TP' | 'MANUAL_CLOSE' | 'TOTAL_PROFIT_TARGET' | 'TREND_SHIFT_EXIT';
  isPaper: boolean;
  closedAt: string;
  timestamp: number;
  layersFilled?: string;
  layersDetail?: {
    layerIndex: number;
    price: number;
    qty: number;
    marginUsdt: number;
    volumeUsdt?: number;
    vol24hUsdt?: number;
    marketVolume1mUsdt?: number;
    rsi?: number;
    ema?: number;
    emaRelation?: 'ABOVE' | 'BELOW';
    emaDesc?: string;
    status: string;
    filledAt?: number;
  }[];
  targetTpPrice?: number;
  targetTp2Price?: number;
  hardSlPrice?: number;
  partialTpDone?: boolean;
  paramsSnapshot?: Record<string, any>;
  marketSnapshot?: MarketSnapshot;
  highestPrice?: number; // Harga tertinggi yang pernah dilalui koin selama trade berjalan (ATH Trade)
  lowestPrice?: number;  // Harga terendah yang pernah dilalui koin selama trade berjalan (ATL Trade)
  mfePct?: number;       // Maximum Favorable Excursion (% keuntungan maksimal teoretis selama posisi berjalan)
  maePct?: number;
  peakPnlPct?: number;
  postExit30m?: PostExitSnapshot;
  smartMoneyFlowStatus?: SmartMoneyFlowStatus;
  slDescription?: string;
  entryReason?: string;
  btcTrendStatus?: BtcTrendSnapshot;
  fundingRatePct?: number;
  rsi15m?: number;
  priceChange24hPct?: number; // Perubahan harga 24 jam saat entry (%)
  isExhaustion?: boolean;
  exhaustionDetail?: string;
}

export interface EngineStatus {
  userId?: string;
  isRunning: boolean;
  tradingMode: 'PAPER' | 'LIVE';
  virtualBalance: number;
  realBalance?: number;
  liveAvailableBalance?: number;
  activePositionsCount: number;
  spikesDetectedToday: number;
  totalSpikes?: number;
  totalTrades: number;
  winRate: number;
  accumulatedPnl: number;
  dailyPnl?: number;
  dailyWinRate?: number;
  dailyTradesCount?: number;
  dailyWinsCount?: number;
  dailyLossesCount?: number;
  activePositions: ActivePosition[];
  recentSpikes: SpikeAlert[];
  recentTrades: ClosedTrade[];
  dailySnapshots?: DailySnapshot[];
  cooldownCoins: { symbol: string; until: number }[];
  monitoredCoinsCount?: number;
  ticksPerSecond?: number;
  marketDataAgeMs?: number;
  binancePingMs?: number;
  leverage?: number;
  marginType?: 'CROSSED' | 'ISOLATED';
  usedWeight1m?: number;
  orderCount10s?: number;
  wsConnected?: boolean;
  btcTrendStatus?: BtcTrendStatus;
  scheduleStatus?: ScheduleStatus;
  pendingSignals?: PendingSignalWatchlistItem[];
  antiMartingaleAutoLadder?: {
    enabled: boolean;
    active: boolean;
    winRate: number;
    totalSample: number;
    wins: number;
    lowThreshold: number;
    highThreshold: number;
    hysteresisBuffer: number;
  };
  antiMartingaleSpikeStatus?: {
    enabled: boolean;
    currentThreshold: number;
    periodName: 'Weekend' | 'Weekday';
    isWeekend: boolean;
    wibDayName: string;
  };
  macroCooldown?: {
    longUntil?: number;
    shortUntil?: number;
    longRemainingMins?: number;
    shortRemainingMins?: number;
  };
}

export interface LogEntry {
  id: string;
  userId?: string;
  timestamp: string;
  time?: number;
  level: 'INFO' | 'SUCCESS' | 'WARN' | 'ERROR' | 'SNIPER';
  message: string;
  symbol?: string;
}

export interface TuningProposal {
  id: string;
  createdAt: number;
  status: 'PROPOSED' | 'APPLIED' | 'REJECTED' | 'ROLLED_BACK';
  currentParams: Record<string, number>;
  proposedParams: Record<string, number>;
  deltas: Record<string, number>;
  rationale: string[];
  metrics: {
    totalTradesAnalyzed: number;
    winRateBefore: number;
    avgPnlPctBefore: number;
    profitFactorBefore: number;
    winnersCount: number;
    losersCount: number;
    hardStopExitsCount: number;
    timeLimitExitsCount: number;
  };
  appliedAt?: number;
}

export interface TuningHistoryRecord {
  id: string;
  proposal: TuningProposal;
  previousConfigSnapshot: Record<string, any>;
  status: 'PROPOSED' | 'APPLIED' | 'REJECTED' | 'ROLLED_BACK';
  appliedAt?: number;
  createdAt: number;
}

export interface UserRecord {
  id: string;
  username: string;
  passwordHash: string;
  role: 'ADMIN' | 'USER';
  displayName: string;
  status: 'ACTIVE' | 'DISABLED';
  config: BotConfig;
  virtualBalance: number;
  createdAt: string;
  updatedAt: string;
}

export interface UserSummary {
  id: string;
  username: string;
  displayName: string;
  role: 'ADMIN' | 'USER';
  status: 'ACTIVE' | 'DISABLED';
  tradingMode: 'LIVE' | 'PAPER';
  virtualBalance: number;
  todayPnl: number;
  todayPnlPct: number;
  totalTrades: number;
  winRate: number;
  activePositionsCount: number;
  keyParams: {
    spikeMinPercent: number;
    takeProfitPct: number;
    stopLossPct: number;
    leverage: number;
    marginPerLayer: number;
    maxActivePositions: number;
  };
}

