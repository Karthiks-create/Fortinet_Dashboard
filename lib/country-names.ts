/**
 * GSC reports countries as lowercase ISO 3166-1 alpha-3 codes ("usa", "ind").
 * Names come from Intl.DisplayNames via the alpha-2 code; unknown codes are
 * shown as the upper-case code so nothing is hidden or guessed.
 */
const ALPHA3_TO_ALPHA2 = Object.fromEntries(('AFG:AF ALA:AX ALB:AL DZA:DZ ASM:AS AND:AD AGO:AO AIA:AI ATA:AQ ATG:AG ARG:AR ARM:AM ABW:AW AUS:AU AUT:AT AZE:AZ BHS:BS BHR:BH BGD:BD BRB:BB BLR:BY BEL:BE BLZ:BZ BEN:BJ BMU:BM BTN:BT BOL:BO BES:BQ BIH:BA BWA:BW BVT:BV BRA:BR IOT:IO BRN:BN BGR:BG BFA:BF BDI:BI CPV:CV KHM:KH CMR:CM CAN:CA CYM:KY CAF:CF TCD:TD CHL:CL CHN:CN CXR:CX CCK:CC COL:CO COM:KM COG:CG COD:CD COK:CK CRI:CR CIV:CI HRV:HR CUB:CU CUW:CW CYP:CY CZE:CZ DNK:DK DJI:DJ DMA:DM DOM:DO ECU:EC EGY:EG SLV:SV GNQ:GQ ERI:ER EST:EE SWZ:SZ ETH:ET FLK:FK FRO:FO FJI:FJ FIN:FI FRA:FR GUF:GF PYF:PF ATF:TF GAB:GA GMB:GM GEO:GE DEU:DE GHA:GH GIB:GI GRC:GR GRL:GL GRD:GD GLP:GP GUM:GU GTM:GT GGY:GG GIN:GN GNB:GW GUY:GY HTI:HT HMD:HM VAT:VA HND:HN HKG:HK HUN:HU ISL:IS IND:IN IDN:ID IRN:IR IRQ:IQ IRL:IE IMN:IM ISR:IL ITA:IT JAM:JM JPN:JP JEY:JE JOR:JO KAZ:KZ KEN:KE KIR:KI PRK:KP KOR:KR KWT:KW KGZ:KG LAO:LA LVA:LV LBN:LB LSO:LS LBR:LR LBY:LY LIE:LI LTU:LT LUX:LU MAC:MO MDG:MG MWI:MW MYS:MY MDV:MV MLI:ML MLT:MT MHL:MH MTQ:MQ MRT:MR MUS:MU MYT:YT MEX:MX FSM:FM MDA:MD MCO:MC MNG:MN MNE:ME MSR:MS MAR:MA MOZ:MZ MMR:MM NAM:NA NRU:NR NPL:NP NLD:NL NCL:NC NZL:NZ NIC:NI NER:NE NGA:NG NIU:NU NFK:NF MKD:MK MNP:MP NOR:NO OMN:OM PAK:PK PLW:PW PSE:PS PAN:PA PNG:PG PRY:PY PER:PE PHL:PH PCN:PN POL:PL PRT:PT PRI:PR QAT:QA REU:RE ROU:RO RUS:RU RWA:RW BLM:BL SHN:SH KNA:KN LCA:LC MAF:MF SPM:PM VCT:VC WSM:WS SMR:SM STP:ST SAU:SA SEN:SN SRB:RS SYC:SC SLE:SL SGP:SG SXM:SX SVK:SK SVN:SI SLB:SB SOM:SO ZAF:ZA SGS:GS SSD:SS ESP:ES LKA:LK SDN:SD SUR:SR SJM:SJ SWE:SE CHE:CH SYR:SY TWN:TW TJK:TJ TZA:TZ THA:TH TLS:TL TGO:TG TKL:TK TON:TO TTO:TT TUN:TN TUR:TR TKM:TM TCA:TC TUV:TV UGA:UG UKR:UA ARE:AE GBR:GB USA:US UMI:UM URY:UY UZB:UZ VUT:VU VEN:VE VNM:VN VGB:VG VIR:VI WLF:WF ESH:EH YEM:YE ZMB:ZM ZWE:ZW XKK:XK')
  .split(' ').map(pair => pair.split(':') as [string, string]));

let names: Intl.DisplayNames | null = null;
try { names = new Intl.DisplayNames(['en'], { type: 'region' }); } catch { names = null; }

export function countryName(code: string): string {
  const upper = code.trim().toUpperCase();
  if (upper === 'ZZZ') return 'Unknown region';
  const alpha2 = ALPHA3_TO_ALPHA2[upper];
  const name = alpha2 && names ? names.of(alpha2) : undefined;
  return name && name !== alpha2 ? name : upper;
}

/** "United States (USA)", keeping the GSC code visible for traceability. */
export const countryLabel = (code: string) => { const name = countryName(code); return name === code.toUpperCase() ? name : `${name} (${code.toUpperCase()})`; };

/** All GSC country codes (ISO alpha-3, lower case). */
export const COUNTRY_CODES = Object.keys(ALPHA3_TO_ALPHA2).map(code => code.toLowerCase());

const COUNTRY_SYNONYMS: Record<string, string> = {
  us: 'usa', usa: 'usa', 'u.s.': 'usa', 'u.s.a.': 'usa', america: 'usa', 'united states of america': 'usa', uk: 'gbr', 'u.k.': 'gbr', britain: 'gbr', 'great britain': 'gbr', england: 'gbr',
  uae: 'are', emirates: 'are', korea: 'kor', 'south korea': 'kor', russia: 'rus', turkey: 'tur', türkiye: 'tur', turkiye: 'tur', vietnam: 'vnm', 'viet nam': 'vnm', czechia: 'cze', 'czech republic': 'cze', holland: 'nld',
};
let byName: Map<string, string> | null = null;
/** Country names (English, plus common short forms) mapped to GSC alpha-3 codes. */
export function countryNameIndex(): Map<string, string> {
  if (byName) return byName;
  byName = new Map(Object.entries(COUNTRY_SYNONYMS));
  for (const code of COUNTRY_CODES) { const name = countryName(code).toLowerCase(); if (name && name !== code && !/unknown/.test(name)) byName.set(name, code); }
  return byName;
}
