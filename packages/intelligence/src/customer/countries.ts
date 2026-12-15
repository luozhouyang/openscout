const PLACEHOLDERS = new Set([
  'all',
  'any',
  'global',
  'international',
  'n/a',
  'na',
  'none',
  'other',
  'unknown',
  'world',
  'worldwide',
]);

/** ISO-3166 alpha-2 valid country codes (UK is an alias mapped separately to GB). */
const ISO_COUNTRY_CODES: ReadonlySet<string> = new Set(
  `AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ
BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ
CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ
DE DJ DK DM DO DZ
EC EE EG EH ER ES ET
FI FJ FK FM FO FR
GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY
HK HM HN HR HT HU
ID IE IL IM IN IO IQ IR IS IT
JE JM JO JP
KE KG KH KI KM KN KP KR KW KY KZ
LA LB LC LI LK LR LS LT LU LV LY
MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ
NA NC NE NF NG NI NL NO NP NR NU NZ
OM
PA PE PF PG PH PK PL PM PN PR PS PT PW PY
QA
RE RO RS RU RW
SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ
TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ
UA UG UM US UY UZ
VA VC VE VG VI VN VU
WF WS
YE YT
ZA ZM ZW`.split(/\s+/),
);

const COUNTRY_NAMES: Readonly<Record<string, string>> = {
  'united states': 'US',
  'united states of america': 'US',
  usa: 'US',
  美国: 'US',
  'united kingdom': 'GB',
  'great britain': 'GB',
  uk: 'GB',
  英国: 'GB',
  canada: 'CA',
  加拿大: 'CA',
  germany: 'DE',
  德国: 'DE',
  france: 'FR',
  法国: 'FR',
  australia: 'AU',
  澳大利亚: 'AU',
  japan: 'JP',
  日本: 'JP',
  singapore: 'SG',
  新加坡: 'SG',
};

export function normalizeCountry(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (trimmed === undefined || trimmed.length === 0) return undefined;
  const lower = trimmed.toLowerCase();
  if (/^[a-z]{2}$/i.test(trimmed)) {
    const code = trimmed.toUpperCase();
    if (code === 'UK') return 'GB';
    return ISO_COUNTRY_CODES.has(code) ? code : undefined;
  }
  if (PLACEHOLDERS.has(lower)) return undefined;
  return COUNTRY_NAMES[lower] ?? trimmed;
}
