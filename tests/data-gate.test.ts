import { describe, expect, it } from 'vitest';
import { CAPS, extractNumbers, hashtagToHeadline, hashtagWords, runDataGate } from '../src/compose/data-gate.js';
import type { Trend } from '../src/collect/parse-trends.js';
import type { HashtagPost } from '../src/collect/hashtag-reader.js';

function trend(over: Partial<Trend> = {}): Trend {
  return {
    hashtag: '#USJoblessClaimsFallTo206000',
    hashtagId: 1,
    rank: 1,
    viewCount: 137_290,
    contentCount: 1856,
    tradingPairs: [],
    ...over,
  };
}

function post(text: string): HashtagPost {
  return { id: '1', authorName: 'someone', text, likeCount: 0, viewCount: 100 };
}

describe('hashtagToHeadline', () => {
  it('splits CamelCase and digits into readable words', () => {
    expect(hashtagToHeadline('#USJoblessClaimsFallTo206000')).toBe('US JOBLESS CLAIMS FALL TO 206000');
  });

  it('handles a hashtag with symbols', () => {
    expect(hashtagToHeadline('#SanDiskStockJumpsNearly14%')).toContain('14%');
  });
});

describe('hashtagToHeadline real hashtags', () => {
  it.each([
    ['#BitcoinActiveSupplyInProfitDropsBelow45%', 'BITCOIN ACTIVE SUPPLY IN PROFIT DROPS BELOW 45%'],
    ['#BitgetHotWalletBreachTiedToThirdPartySecurityFlaw', 'BITGET HOT WALLET BREACH TIED TO THIRD PARTY SECURITY FLAW'],
    ['#BitwiseLaunchesFirstSpotNEARETF', 'BITWISE LAUNCHES FIRST SPOT NEAR ETF'],
    ['#CEARenamesToBNBStandardUnderBNC', 'CEA RENAMES TO BNB STANDARD UNDER BNC'],
    ['#ChainlinkLaunchesBankSWIFTLedgerFramework', 'CHAINLINK LAUNCHES BANK SWIFT LEDGER FRAMEWORK'],
    ['#EarningsSeason', 'EARNINGS SEASON'],
    ['#MulticoinInvestsInGrass', 'MULTICOIN INVESTS IN GRASS'],
    ['#OpenAIUnveilsAlwaysOnAgentDots', 'OPENAI UNVEILS ALWAYS ON AGENT DOTS'],
    ['#PolkadotCommunityApprovesNewStrategyWith97%Vote', 'POLKADOT COMMUNITY APPROVES NEW STRATEGY WITH 97% VOTE'],
    ['#SECChairWantsStockMarketsOnChain', 'SEC CHAIR WANTS STOCK MARKETS ON CHAIN'],
    ['#TONStrategyReports$23.97MQ3NetLoss', 'TON STRATEGY REPORTS $23.97M Q3 NET LOSS'],
    ['#TradFiForBeginners', 'TRADFI FOR BEGINNERS'],
    ['#TrumpRejectsAIRulesForVoluntaryAudits', 'TRUMP REJECTS AI RULES FOR VOLUNTARY AUDITS'],
    ['#USJobOpeningsFallToFiveMonthLow', 'US JOB OPENINGS FALL TO FIVE MONTH LOW'],
    ['#USPPIMissMayEaseBTCPressure', 'US PPI MISS MAY EASE BTC PRESSURE'],
    ['#USSpotXRPETFsSeeLargestWeeklyOutflowIn8Months', 'US SPOT XRP ETFS SEE LARGEST WEEKLY OUTFLOW IN 8 MONTHS'],
    ['#WORPTLetsTouristsConvertCryptoToThaiBaht', 'WORPT LETS TOURISTS CONVERT CRYPTO TO THAI BAHT'],
    ['#WhatWillDriveCryptoandStocks’NextRebound?', 'WHAT WILL DRIVE CRYPTO AND STOCKS’ NEXT REBOUND?'],
    ['#WhoWillSucceedJensenHuangatNvidia?', 'WHO WILL SUCCEED JENSEN HUANG AT NVIDIA?'],
    ['#dYdXPlansV9.9UpgradeToShiftUSDCToInjective', 'DYDX PLANS V9.9 UPGRADE TO SHIFT USDC TO INJECTIVE'],
  ])('%s', (input, expected) => {
    expect(hashtagToHeadline(input)).toBe(expected);
  });
});

describe('hashtagToHeadline guard cases', () => {
  it.each([
    ['#PolandBansCryptoAds', 'POLAND BANS CRYPTO ADS'],
    ['#ThailandLaunchesSandbox', 'THAILAND LAUNCHES SANDBOX'],
    ['#StandardCharteredRaisesTarget', 'STANDARD CHARTERED RAISES TARGET'],
    ['#DemandForETHSurges', 'DEMAND FOR ETH SURGES'],
    ['#GreatRotationIntoAlts', 'GREAT ROTATION INTO ALTS'],
    ['#FlatFeesReturnToCoinbase', 'FLAT FEES RETURN TO COINBASE'],
    ['#CombatFraudTaskForce', 'COMBAT FRAUD TASK FORCE'],
    ['#FormatWarsOverStablecoins', 'FORMAT WARS OVER STABLECOINS'],
    ['#BitcoinPriceHits100K', 'BITCOIN PRICE HITS 100K'],
    ['#CryptoMarketsRally', 'CRYPTO MARKETS RALLY'],
    ['#ProofOfReservesUpdate', 'PROOF OF RESERVES UPDATE'],
    ['#BlackRockBuysMoreETH', 'BLACKROCK BUYS MORE ETH'],
    ['#DeFiTVLHits$200B', 'DEFI TVL HITS $200B'],
  ])('%s', (input, expected) => {
    expect(hashtagToHeadline(input)).toBe(expected);
  });
});

describe('hashtagToHeadline glued function words', () => {
  it.each([
    ['#ThreatActorsTargetBridges', 'THREAT ACTORS TARGET BRIDGES'],
    ['#RepeatHackHitsDEX', 'REPEAT HACK HITS DEX'],
    ['#DefeatForSECInCourt', 'DEFEAT FOR SEC IN COURT'],
    ['#DemocratLeaderBacksBill', 'DEMOCRAT LEADER BACKS BILL'],
    ['#HollandCasinoAcceptsBTC', 'HOLLAND CASINO ACCEPTS BTC'],
    ['#SwitzerlandApprovesETF', 'SWITZERLAND APPROVES ETF'],
    ['#MainlandChinaBansMining', 'MAINLAND CHINA BANS MINING'],
    ['#HabitatForCryptoFund', 'HABITAT FOR CRYPTO FUND'],
    ['#WithstandSellPressure', 'WITHSTAND SELL PRESSURE'],
    ['#WhatWillDriveCryptoandStocks’NextRebound?', 'WHAT WILL DRIVE CRYPTO AND STOCKS’ NEXT REBOUND?'],
    ['#WhoWillSucceedJensenHuangatNvidia?', 'WHO WILL SUCCEED JENSEN HUANG AT NVIDIA?'],
    ['#BitcoinandEthereumRally', 'BITCOIN AND ETHEREUM RALLY'],
    ['#SolanaatRecordHigh', 'SOLANA AT RECORD HIGH'],
    ['#WombatWalletLaunches', 'WOMBAT WALLET LAUNCHES'],
    ['#CopycatTokenScam', 'COPYCAT TOKEN SCAM'],
    // 2026-11-17 trends.
    ['#NvidiaBoardNotConsideringHuang’sReturnasCEO', 'NVIDIA BOARD NOT CONSIDERING HUANG’S RETURN AS CEO'],
    ['#StrategySells2.09MMSTRSharesFor$244.7M', 'STRATEGY SELLS 2.09M MSTR SHARES FOR $244.7M'],
    ['#AtlasProtocolUpgrade', 'ATLAS PROTOCOL UPGRADE'],
    ['#KansasCityBank', 'KANSAS CITY BANK'],
    ['#TONStrategyReports$23.97MQ3NetLoss', 'TON STRATEGY REPORTS $23.97M Q3 NET LOSS'],
  ])('%s', (input, expected) => {
    expect(hashtagToHeadline(input)).toBe(expected);
  });
});

describe('extractNumbers', () => {
  it('finds figures worth putting on a card', () => {
    const numbers = extractNumbers([post('Strategy sold $333.7M of stock while BTC fell 2.4%')]);
    expect(numbers).toContain('$333.7M');
    expect(numbers).toContain('2.4%');
  });

  it('ignores bare small integers, which count nothing in particular', () => {
    expect(extractNumbers([post('There are 3 things to note and 12 more later')])).toEqual([]);
  });

  it('drops figures too long for the focal cap', () => {
    const numbers = extractNumbers([post('The value was 123456789012345678 exactly')]);
    expect(numbers.every((n) => n.length <= CAPS.focal_number)).toBe(true);
  });

  it('deduplicates repeated figures', () => {
    const numbers = extractNumbers([post('$5.2B and again $5.2B and once more $5.2B')]);
    expect(numbers.filter((n) => n === '$5.2B')).toHaveLength(1);
  });
});

describe('headline lines on the card', () => {
  const lines = (hashtag: string) => {
    const g = runDataGate({ trend: trend({ hashtag }), topPosts: [post('Up 12% on the week.')] });
    if (!g.ok) throw new Error(g.reason);
    return [g.available.headline_1, g.available.headline_2].filter(Boolean) as string[];
  };

  it('cuts a headline too long for two lines before a phrase, never inside a word', () => {
    // 2026-11-17: the card read "$1.065B OUTFLOWS FOR THIRD S".
    expect(lines('#BitcoinSpotETFsPost$1.065BOutflowsForThirdStraightWeek')).toEqual([
      'BITCOIN SPOT ETFS POST',
      '$1.065B OUTFLOWS',
    ]);
  });

  it('groups long numbers, as the post does', () => {
    expect(lines('#About64000BitcoinMiningMachinesReportedlyHijacked')).toEqual([
      'ABOUT 64,000 BITCOIN MINING',
      'MACHINES REPORTEDLY HIJACKED',
    ]);
  });

  it('keeps every line within the cap and made of whole words of the hashtag', () => {
    for (const tag of [
      '#BitcoinSpotETFsPost$1.065BOutflowsForThirdStraightWeek',
      '#USSpotXRPETFsSeeLargestWeeklyOutflowIn8Months',
      '#BitgetHotWalletBreachTiedToThirdPartySecurityFlaw',
      '#WhatWillDriveCryptoandStocks’NextRebound?',
      '#KavaSaysAbnormalActivityLimitedToKavaLend',
    ]) {
      const words = new Set(hashtagToHeadline(tag).replace(/(\d),(\d)/g, '$1$2').split(' '));
      for (const line of lines(tag)) {
        expect(line.length, line).toBeLessThanOrEqual(CAPS.headline_line);
        for (const w of line.replace(/(\d),(\d)/g, '$1$2').split(' ')) expect(words.has(w), `${tag}: ${w}`).toBe(true);
      }
    }
  });
});

describe('runDataGate', () => {
  it('passes when the top posts supply a headline figure', () => {
    const result = runDataGate({
      trend: trend(),
      topPosts: [post('Jobless claims fell to 206,000, the lowest print since $1.2B in revisions')],
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.available.focal_number).toBeTruthy();
      expect(result.available.stat_tiles!.length).toBeGreaterThanOrEqual(2);
      expect(result.available.brand_mark).toBe('@lavopavden · exploits / tokenomics');
    }
  });

  it('fails when no post carries a usable figure — a stat card with no number is not a visual', () => {
    const result = runDataGate({
      trend: trend(),
      topPosts: [post('Everyone is talking about this today and it feels significant')],
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.missing).toContain('focal_number');
      expect(result.reason).toMatch(/not a visual/);
    }
  });

  it('fails when there are no posts at all to mine', () => {
    expect(runDataGate({ trend: trend(), topPosts: [] }).ok).toBe(false);
  });

  it('always fills the two tiles that trend metadata guarantees', () => {
    // priceChange is almost always null, so views and posts are the only
    // figures available without reading the posts themselves.
    const result = runDataGate({ trend: trend(), topPosts: [post('BTC hit $79,400 this week')] });
    if (!result.ok) expect.unreachable('gate should have passed');

    const labels = result.available.stat_tiles!.map((t) => t.label);
    expect(labels).toContain('views');
    expect(labels).toContain('posts');
  });

  it('honours the per-field caps from the visual guidelines', () => {
    const result = runDataGate({
      trend: trend({ hashtag: '#AnExtremelyLongHashtagAboutSomethingVeryComplicatedIndeed' }),
      topPosts: [post('The figure was $12.5B in total')],
    });
    if (!result.ok) expect.unreachable('gate should have passed');

    const a = result.available;
    expect(a.headline_1!.length).toBeLessThanOrEqual(CAPS.headline_line);
    expect(a.headline_2?.length ?? 0).toBeLessThanOrEqual(CAPS.headline_line);
    expect(a.focal_number!.length).toBeLessThanOrEqual(CAPS.focal_number);
    for (const tile of a.stat_tiles!) {
      expect(tile.value.length).toBeLessThanOrEqual(CAPS.stat_value);
    }
  });

  it('defaults to the neutral macro card, since a falling number is not a warning', () => {
    const result = runDataGate({ trend: trend(), topPosts: [post('Yield hit 5.12% today')] });
    if (!result.ok) expect.unreachable('gate should have passed');

    expect(result.available.mood_variant).toBe('neutral');
    expect(result.available.visual_type).toBe('macro_card');
    expect(result.available.top_label).toBe('MACRO CARD');
  });

  it('compacts large counts so they fit a tile', () => {
    const result = runDataGate({
      trend: trend({ viewCount: 137_290 }),
      topPosts: [post('claims came in at 206,000')],
    });
    if (!result.ok) expect.unreachable('gate should have passed');

    const views = result.available.stat_tiles!.find((t) => t.label === 'views')!;
    expect(views.value).toBe('137.3K');
  });
});

describe('hashtagToHeadline currency handling', () => {
  it('separates a word that follows a percent sign', () => {
    expect(hashtagToHeadline('#BTCDrops3.4%To$77383')).toBe('BTC DROPS 3.4% TO $77383');
  });

  it('separates a currency figure that runs into the surrounding words', () => {
    expect(hashtagToHeadline('#TRUMPBreaksAbove$3.4HighestSinceMarch21')).toBe(
      'TRUMP BREAKS ABOVE $3.4 HIGHEST SINCE MARCH 21',
    );
  });
});

describe('figures that are not statistics', () => {
  it('skips a bare year, which is the most eye-catching thing on a card and means nothing', () => {
    // Seen on the first rendered card: "FY2026 Q4" put 2026 on the panel.
    const numbers = extractNumbers([post('Micron FY2026 Q4 earnings land at $12.5B')]);
    expect(numbers).not.toContain('2026');
    expect(numbers).toContain('$12.5B');
  });

  it('keeps a four-digit number that is not a year', () => {
    expect(extractNumbers([post('The reading came in at 1,250 units')])).toContain('1,250');
  });

  it('drops a figure too long for a tile rather than truncating it into a different number', () => {
    // Slicing "29,000" to the 8-char cap produced "29," on the first card.
    const result = runDataGate({
      trend: trend(),
      topPosts: [post('Headline was $12.5B, with 29,000,000 units and 86% share')],
    });
    if (!result.ok) expect.unreachable('gate should have passed');

    for (const tile of result.available.stat_tiles!) {
      expect(tile.value).not.toMatch(/[,.]$/);
      expect(tile.value.length).toBeLessThanOrEqual(CAPS.stat_value);
    }
  });
});

describe('numbers mangled by punctuation', () => {
  it('does not take a sentence-ending period as part of the number', () => {
    // Rendered card showed "7." as the headline figure, from "GPT-7. The agent".
    const numbers = extractNumbers([post('They shipped GPT-7. The agent runs $4.2B in volume.')]);
    expect(numbers).not.toContain('7.');
    expect(numbers.every((n) => !/[.,]$/.test(n))).toBe(true);
  });

  it('requires a figure to carry a unit or real magnitude', () => {
    expect(extractNumbers([post('There were 55 posts and 772 views.')])).not.toContain('55');
  });

  it('still keeps figures that mean something', () => {
    const numbers = extractNumbers([post('Volume hit $4.2B, up 86%, across 29,000 wallets.')]);
    expect(numbers).toContain('$4.2B');
    expect(numbers).toContain('86%');
  });
});

describe('hashtagToHeadline closing punctuation', () => {
  it('keeps the question mark on the word before it', () => {
    expect(hashtagToHeadline('#CanCloudGrowAbout70%YoY?')).toBe('CAN CLOUD GROW ABOUT 70% YOY?');
  });
});

describe('hashtagWords', () => {
  it.each([
    ['#CubaToRespondMilitarilyToUSStrikes', ['#Cuba', 'To', 'Respond', 'Militarily', 'To', 'US', 'Strikes']],
    ['#BTCReboundsAbove$60KAmidWhaleDipBuying', ['#BTC', 'Rebounds', 'Above', '$60K', 'Amid', 'Whale', 'Dip', 'Buying']],
    ['#CanCloudGrowAbout70%YoY?', ['#Can', 'Cloud', 'Grow', 'About', '70%', 'YoY?']],
    ['#fifa', ['#fifa']],
  ])('cuts %s where its words meet, and keeps every letter as it was', (tag, words) => {
    expect(hashtagWords(tag)).toEqual(words);
    expect(hashtagWords(tag).join('')).toBe(tag);
  });
});
