/**
 * Expected SHA-256 digest of the canonical newline-terminated official BIP-39
 * English 2048-word list used to verify wordlist integrity at runtime.
 */
export const BIP39_ENGLISH_WORDLIST_SHA256 =
  '2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda';

/** Default PBKDF2-HMAC-SHA256 iteration count for recovery phrase key derivation. */
export const DEFAULT_PBKDF2_ITERATIONS = 600_000;

/** Minimum allowed PBKDF2-HMAC-SHA256 iteration count for recovery key wraps. */
export const MIN_PBKDF2_ITERATIONS = 10_000;

/** Upper bound on PBKDF2-HMAC-SHA256 iterations to guard against CPU-exhaustion archives. */
export const MAX_PBKDF2_ITERATIONS = 5_000_000;

/** Format magic string identifying serialized `.platevault.enc` v1 archives. */
export const VAULT_ARCHIVE_MAGIC = 'PLATEVAULT1';

/** Authenticated encryption and key-derivation suite identifier for v1 vault archives. */
export const VAULT_ARCHIVE_CIPHER = 'aes-256-gcm+hkdf-sha256';

/** Hard upper size limit in bytes (16 MiB) enforced when sealing or inspecting a vault archive. */
export const HARD_MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;

/** Maximum lifetime in milliseconds (5 minutes) permitted for a signed device pairing offer. */
export const MAX_PAIRING_TTL_MS = 5 * 60 * 1000;

/** Minimum UTF-8 byte length for forbidden plaintext tokens during archive opacity scans. */
export const MIN_FORBIDDEN_TOKEN_BYTES = 8;

const BIP39_WORDLIST_RAW = [
  'abandon ability able about above absent absorb abstract absurd abuse access accident',
  'account accuse achieve acid acoustic acquire across act action actor actress actual',
  'adapt add addict address adjust admit adult advance advice aerobic affair afford',
  'afraid again age agent agree ahead aim air airport aisle alarm album',
  'alcohol alert alien all alley allow almost alone alpha already also alter',
  'always amateur amazing among amount amused analyst anchor ancient anger angle angry',
  'animal ankle announce annual another answer antenna antique anxiety any apart apology',
  'appear apple approve april arch arctic area arena argue arm armed armor',
  'army around arrange arrest arrive arrow art artefact artist artwork ask aspect',
  'assault asset assist assume asthma athlete atom attack attend attitude attract auction',
  'audit august aunt author auto autumn average avocado avoid awake aware away',
  'awesome awful awkward axis baby bachelor bacon badge bag balance balcony ball',
  'bamboo banana banner bar barely bargain barrel base basic basket battle beach',
  'bean beauty because become beef before begin behave behind believe below belt',
  'bench benefit best betray better between beyond bicycle bid bike bind biology',
  'bird birth bitter black blade blame blanket blast bleak bless blind blood',
  'blossom blouse blue blur blush board boat body boil bomb bone bonus',
  'book boost border boring borrow boss bottom bounce box boy bracket brain',
  'brand brass brave bread breeze brick bridge brief bright bring brisk broccoli',
  'broken bronze broom brother brown brush bubble buddy budget buffalo build bulb',
  'bulk bullet bundle bunker burden burger burst bus business busy butter buyer',
  'buzz cabbage cabin cable cactus cage cake call calm camera camp can',
  'canal cancel candy cannon canoe canvas canyon capable capital captain car carbon',
  'card cargo carpet carry cart case cash casino castle casual cat catalog',
  'catch category cattle caught cause caution cave ceiling celery cement census century',
  'cereal certain chair chalk champion change chaos chapter charge chase chat cheap',
  'check cheese chef cherry chest chicken chief child chimney choice choose chronic',
  'chuckle chunk churn cigar cinnamon circle citizen city civil claim clap clarify',
  'claw clay clean clerk clever click client cliff climb clinic clip clock',
  'clog close cloth cloud clown club clump cluster clutch coach coast coconut',
  'code coffee coil coin collect color column combine come comfort comic common',
  'company concert conduct confirm congress connect consider control convince cook cool copper',
  'copy coral core corn correct cost cotton couch country couple course cousin',
  'cover coyote crack cradle craft cram crane crash crater crawl crazy cream',
  'credit creek crew cricket crime crisp critic crop cross crouch crowd crucial',
  'cruel cruise crumble crunch crush cry crystal cube culture cup cupboard curious',
  'current curtain curve cushion custom cute cycle dad damage damp dance danger',
  'daring dash daughter dawn day deal debate debris decade december decide decline',
  'decorate decrease deer defense define defy degree delay deliver demand demise denial',
  'dentist deny depart depend deposit depth deputy derive describe desert design desk',
  'despair destroy detail detect develop device devote diagram dial diamond diary dice',
  'diesel diet differ digital dignity dilemma dinner dinosaur direct dirt disagree discover',
  'disease dish dismiss disorder display distance divert divide divorce dizzy doctor document',
  'dog doll dolphin domain donate donkey donor door dose double dove draft',
  'dragon drama drastic draw dream dress drift drill drink drip drive drop',
  'drum dry duck dumb dune during dust dutch duty dwarf dynamic eager',
  'eagle early earn earth easily east easy echo ecology economy edge edit',
  'educate effort egg eight either elbow elder electric elegant element elephant elevator',
  'elite else embark embody embrace emerge emotion employ empower empty enable enact',
  'end endless endorse enemy energy enforce engage engine enhance enjoy enlist enough',
  'enrich enroll ensure enter entire entry envelope episode equal equip era erase',
  'erode erosion error erupt escape essay essence estate eternal ethics evidence evil',
  'evoke evolve exact example excess exchange excite exclude excuse execute exercise exhaust',
  'exhibit exile exist exit exotic expand expect expire explain expose express extend',
  'extra eye eyebrow fabric face faculty fade faint faith fall false fame',
  'family famous fan fancy fantasy farm fashion fat fatal father fatigue fault',
  'favorite feature february federal fee feed feel female fence festival fetch fever',
  'few fiber fiction field figure file film filter final find fine finger',
  'finish fire firm first fiscal fish fit fitness fix flag flame flash',
  'flat flavor flee flight flip float flock floor flower fluid flush fly',
  'foam focus fog foil fold follow food foot force forest forget fork',
  'fortune forum forward fossil foster found fox fragile frame frequent fresh friend',
  'fringe frog front frost frown frozen fruit fuel fun funny furnace fury',
  'future gadget gain galaxy gallery game gap garage garbage garden garlic garment',
  'gas gasp gate gather gauge gaze general genius genre gentle genuine gesture',
  'ghost giant gift giggle ginger giraffe girl give glad glance glare glass',
  'glide glimpse globe gloom glory glove glow glue goat goddess gold good',
  'goose gorilla gospel gossip govern gown grab grace grain grant grape grass',
  'gravity great green grid grief grit grocery group grow grunt guard guess',
  'guide guilt guitar gun gym habit hair half hammer hamster hand happy',
  'harbor hard harsh harvest hat have hawk hazard head health heart heavy',
  'hedgehog height hello helmet help hen hero hidden high hill hint hip',
  'hire history hobby hockey hold hole holiday hollow home honey hood hope',
  'horn horror horse hospital host hotel hour hover hub huge human humble',
  'humor hundred hungry hunt hurdle hurry hurt husband hybrid ice icon idea',
  'identify idle ignore ill illegal illness image imitate immense immune impact impose',
  'improve impulse inch include income increase index indicate indoor industry infant inflict',
  'inform inhale inherit initial inject injury inmate inner innocent input inquiry insane',
  'insect inside inspire install intact interest into invest invite involve iron island',
  'isolate issue item ivory jacket jaguar jar jazz jealous jeans jelly jewel',
  'job join joke journey joy judge juice jump jungle junior junk just',
  'kangaroo keen keep ketchup key kick kid kidney kind kingdom kiss kit',
  'kitchen kite kitten kiwi knee knife knock know lab label labor ladder',
  'lady lake lamp language laptop large later latin laugh laundry lava law',
  'lawn lawsuit layer lazy leader leaf learn leave lecture left leg legal',
  'legend leisure lemon lend length lens leopard lesson letter level liar liberty',
  'library license life lift light like limb limit link lion liquid list',
  'little live lizard load loan lobster local lock logic lonely long loop',
  'lottery loud lounge love loyal lucky luggage lumber lunar lunch luxury lyrics',
  'machine mad magic magnet maid mail main major make mammal man manage',
  'mandate mango mansion manual maple marble march margin marine market marriage mask',
  'mass master match material math matrix matter maximum maze meadow mean measure',
  'meat mechanic medal media melody melt member memory mention menu mercy merge',
  'merit merry mesh message metal method middle midnight milk million mimic mind',
  'minimum minor minute miracle mirror misery miss mistake mix mixed mixture mobile',
  'model modify mom moment monitor monkey monster month moon moral more morning',
  'mosquito mother motion motor mountain mouse move movie much muffin mule multiply',
  'muscle museum mushroom music must mutual myself mystery myth naive name napkin',
  'narrow nasty nation nature near neck need negative neglect neither nephew nerve',
  'nest net network neutral never news next nice night noble noise nominee',
  'noodle normal north nose notable note nothing notice novel now nuclear number',
  'nurse nut oak obey object oblige obscure observe obtain obvious occur ocean',
  'october odor off offer office often oil okay old olive olympic omit',
  'once one onion online only open opera opinion oppose option orange orbit',
  'orchard order ordinary organ orient original orphan ostrich other outdoor outer output',
  'outside oval oven over own owner oxygen oyster ozone pact paddle page',
  'pair palace palm panda panel panic panther paper parade parent park parrot',
  'party pass patch path patient patrol pattern pause pave payment peace peanut',
  'pear peasant pelican pen penalty pencil people pepper perfect permit person pet',
  'phone photo phrase physical piano picnic picture piece pig pigeon pill pilot',
  'pink pioneer pipe pistol pitch pizza place planet plastic pl' +
    'ate play please',
  'pledge pluck plug plunge poem poet point polar pole police pond pony',
  'pool popular portion position possible post potato pottery poverty powder power practice',
  'praise predict prefer prepare present pretty prevent price pride primary print priority',
  'prison private prize problem process produce profit program project promote proof property',
  'prosper protect proud provide public pudding pull pulp pulse pumpkin punch pupil',
  'puppy purchase purity purpose purse push put puzzle pyramid quality quantum quarter',
  'question quick quit quiz quote rabbit raccoon race rack radar radio rail',
  'rain raise rally ramp ranch random range rapid rare rate rather raven',
  'raw razor ready real reason rebel rebuild recall receive recipe record recycle',
  'reduce reflect reform refuse region regret regular reject relax release relief rely',
  'remain remember remind remove render renew rent reopen repair repeat replace report',
  'require rescue resemble resist resource response result retire retreat return reunion reveal',
  'review reward rhythm rib ribbon rice rich ride ridge rifle right rigid',
  'ring riot ripple risk ritual rival river road roast robot robust rocket',
  'romance roof rookie room rose rotate rough round route royal rubber rude',
  'rug rule run runway rural sad saddle sadness safe sail salad salmon',
  'salon salt salute same sample sand satisfy satoshi sauce sausage save say',
  'scale scan scare scatter scene scheme school science scissors scorpion scout scrap',
  'screen script scrub sea search season seat second secret section security seed',
  'seek segment select sell seminar senior sense sentence series service session settle',
  'setup seven shadow shaft shallow share shed shell sheriff shield shift shine',
  'ship shiver shock shoe shoot shop short shoulder shove shrimp shrug shuffle',
  'shy sibling sick side siege sight sign silent silk silly silver similar',
  'simple since sing siren sister situate six size skate sketch ski skill',
  'skin skirt skull slab slam sleep slender slice slide slight slim slogan',
  'slot slow slush small smart smile smoke smooth snack snake snap sniff',
  'snow soap soccer social sock soda soft solar soldier solid solution solve',
  'someone song soon sorry sort soul sound soup source south space spare',
  'spatial spawn speak special speed spell spend sphere spice spider spike spin',
  'spirit split spoil sponsor spoon sport spot spray spread spring spy square',
  'squeeze squirrel stable stadium staff stage stairs stamp stand start state stay',
  'steak steel stem step stereo stick still sting stock stomach stone stool',
  'story stove strategy street strike strong struggle student stuff stumble style subject',
  'submit subway success such sudden suffer sugar suggest suit summer sun sunny',
  'sunset super supply supreme sure surface surge surprise surround survey suspect sustain',
  'swallow swamp swap swarm swear sweet swift swim swing switch sword symbol',
  'symptom syrup system table tackle tag tail talent talk tank tape target',
  'task taste tattoo taxi teach team tell ten tenant tennis tent term',
  'test text thank that theme then theory there they thing this thought',
  'three thrive throw thumb thunder ticket tide tiger tilt timber time tiny',
  'tip tired tissue title toast tobacco today toddler toe together toilet token',
  'tomato tomorrow tone tongue tonight tool tooth top topic topple torch tornado',
  'tortoise toss total tourist toward tower town toy track trade traffic tragic',
  'train transfer trap trash travel tray treat tree trend trial tribe trick',
  'trigger trim trip trophy trouble truck true truly trumpet trust truth try',
  'tube tuition tumble tuna tunnel turkey turn turtle twelve twenty twice twin',
  'twist two type typical ugly umbrella unable unaware uncle uncover under undo',
  'unfair unfold unhappy uniform unique unit universe unknown unlock until unusual unveil',
  'update upgrade uphold upon upper upset urban urge usage use used useful',
  'useless usual utility vacant vacuum vague valid valley valve van vanish vapor',
  'various vast vault vehicle velvet vendor venture venue verb verify version very',
  'vessel veteran viable vibrant vicious victory video view village vintage violin virtual',
  'virus visa visit visual vital vivid vocal voice void volcano volume vote',
  'voyage wage wagon wait walk wall walnut want warfare warm warrior wash',
  'wasp waste water wave way wealth weapon wear weasel weather web wedding',
  'weekend weird welcome west wet whale what wheat wheel when where whip',
  'whisper wide width wife wild will win window wine wing wink winner',
  'winter wire wisdom wise wish witness wolf woman wonder wood wool word',
  'work world worry worth wrap wreck wrestle wrist write wrong yard year',
  'yellow you young youth zebra zero zone zoo',
].join(' ');
const BIP39_ENGLISH_WORDS: readonly string[] = BIP39_WORDLIST_RAW.split(' ');
const BIP39_WORD_INDEX = new Map<string, number>(
  BIP39_ENGLISH_WORDS.map((word, index) => [word, index])
);

export const TEXT_ENCODER = new TextEncoder();
export const TEXT_DECODER = new TextDecoder('utf-8', { fatal: true });

// RFC 8410 PKCS#8 prefix for 32-byte X25519 private key seed (OID 1.3.101.110)
const X25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04,
  0x22, 0x04, 0x20,
]);

export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/**
 * Encodes an ordered sequence of strings or byte arrays with big-endian length
 * prefixes so distinct field tuples never collide in domain-separated hashes or AAD.
 */
export function encodeInjectiveFields(
  fields: ReadonlyArray<string | Uint8Array>
): Uint8Array {
  const encoded = fields.map((field) =>
    typeof field === 'string' ? TEXT_ENCODER.encode(field) : field
  );
  let total = 4;
  for (const part of encoded) {
    total += 4 + part.byteLength;
  }
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, encoded.length, false);
  let offset = 4;
  for (const part of encoded) {
    view.setUint32(offset, part.byteLength, false);
    offset += 4;
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x80_00;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, Math.min(i + chunk, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

const BASE64URL_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function base64UrlToBytes(input: string): Uint8Array | null {
  if (typeof input !== 'string' || !/^[A-Za-z0-9_-]*$/.test(input)) {
    return null;
  }
  const rem = input.length % 4;
  if (rem === 1) return null;
  // Reject non-canonical trailing bits in O(1) without re-encoding the full buffer
  if (rem === 2) {
    const lastVal = BASE64URL_CHARS.indexOf(input.at(-1) ?? '');
    if (lastVal === -1 || (lastVal & 0x0f) !== 0) return null;
  } else if (rem === 3) {
    const lastVal = BASE64URL_CHARS.indexOf(input.at(-1) ?? '');
    if (lastVal === -1 || (lastVal & 0x03) !== 0) return null;
  }
  const padded = input + '='.repeat((4 - rem) % 4);
  const b64 = padded.replace(/-/g, '+').replace(/_/g, '/');
  try {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

export function containsBytes(
  haystack: Uint8Array,
  needle: Uint8Array
): boolean {
  const nLen = needle.byteLength;
  if (nLen === 0 || nLen > haystack.byteLength) return false;
  const first = needle[0];
  const limit = haystack.byteLength - nLen;
  for (let i = 0; i <= limit; i++) {
    if (haystack[i] !== first) continue;
    let match = true;
    for (let j = 1; j < nLen; j++) {
      if (haystack[i + j] !== needle[j]) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

export function containsBytesAsciiCaseInsensitive(
  haystack: Uint8Array,
  lowerNeedle: Uint8Array
): boolean {
  const nLen = lowerNeedle.byteLength;
  if (nLen === 0 || nLen > haystack.byteLength) return false;
  const limit = haystack.byteLength - nLen;
  for (let i = 0; i <= limit; i++) {
    let match = true;
    for (let j = 0; j < nLen; j++) {
      const b = haystack[i + j];
      const lowerB = b >= 0x41 && b <= 0x5a ? b + 32 : b;
      if (lowerB !== lowerNeedle[j]) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  return timingSafeEqualBytes(TEXT_ENCODER.encode(a), TEXT_ENCODER.encode(b));
}

export function isAllZero(bytes: Uint8Array): boolean {
  let acc = 0;
  for (const byte of bytes) {
    acc |= byte;
  }
  return acc === 0;
}

export function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

async function sha256Bytes(data: Uint8Array): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', toArrayBuffer(data));
  return new Uint8Array(digest);
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  return bytesToHex(await sha256Bytes(data));
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

export async function hkdfDeriveAesGcmKey(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array
): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(ikm),
    'HKDF',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      hash: 'SHA-256',
      info: toArrayBuffer(info),
      name: 'HKDF',
      salt: toArrayBuffer(salt),
    },
    baseKey,
    { length: 256, name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function hkdfDeriveBits(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array,
  bitLength: number
): Promise<Uint8Array> {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(ikm),
    'HKDF',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      hash: 'SHA-256',
      info: toArrayBuffer(info),
      name: 'HKDF',
      salt: toArrayBuffer(salt),
    },
    baseKey,
    bitLength
  );
  return new Uint8Array(bits);
}

export async function importX25519PrivateKeyFromSeed(
  seed: Uint8Array,
  extractable = false
): Promise<CryptoKey> {
  if (seed.byteLength !== 32) {
    throw new Error('X25519 seed must be exactly 32 bytes');
  }
  const pkcs8 = new Uint8Array(X25519_PKCS8_PREFIX.length + 32);
  pkcs8.set(X25519_PKCS8_PREFIX, 0);
  pkcs8.set(seed, X25519_PKCS8_PREFIX.length);
  return crypto.subtle.importKey(
    'pkcs8',
    toArrayBuffer(pkcs8),
    'X25519',
    extractable,
    ['deriveBits']
  );
}

export async function deriveX25519PublicKeyFromSeed(
  seed: Uint8Array
): Promise<string> {
  const extractablePriv = await importX25519PrivateKeyFromSeed(seed, true);
  const jwk = await crypto.subtle.exportKey('jwk', extractablePriv);
  if (typeof jwk.x !== 'string' || base64UrlToBytes(jwk.x)?.byteLength !== 32) {
    throw new Error('Failed to derive X25519 public key');
  }
  return jwk.x;
}

export async function importX25519PublicKey(
  publicKeyB64Url: string
): Promise<CryptoKey | null> {
  const raw = base64UrlToBytes(publicKeyB64Url);
  if (!raw || raw.byteLength !== 32 || isAllZero(raw)) return null;
  try {
    return await crypto.subtle.importKey(
      'raw',
      toArrayBuffer(raw),
      'X25519',
      false,
      []
    );
  } catch {
    return null;
  }
}

async function importEd25519PublicKey(
  publicKeyB64Url: string
): Promise<CryptoKey | null> {
  const raw = base64UrlToBytes(publicKeyB64Url);
  if (!raw || raw.byteLength !== 32) return null;
  try {
    return await crypto.subtle.importKey(
      'raw',
      toArrayBuffer(raw),
      'Ed25519',
      false,
      ['verify']
    );
  } catch {
    return null;
  }
}

export async function signEd25519(
  privateKey: CryptoKey,
  payload: Uint8Array
): Promise<string> {
  const sig = await crypto.subtle.sign(
    'Ed25519',
    privateKey,
    toArrayBuffer(payload)
  );
  return bytesToBase64Url(new Uint8Array(sig));
}

export async function verifyEd25519(
  publicKeyB64Url: string,
  payload: Uint8Array,
  sigB64Url: string
): Promise<boolean> {
  const key = await importEd25519PublicKey(publicKeyB64Url);
  const sig = base64UrlToBytes(sigB64Url);
  if (!key || !sig || sig.byteLength !== 64) return false;
  try {
    return await crypto.subtle.verify(
      'Ed25519',
      key,
      toArrayBuffer(sig),
      toArrayBuffer(payload)
    );
  } catch {
    return false;
  }
}

/** Validated 12-word BIP-39 recovery mnemonic paired with its 128-bit hex entropy. */
export interface RecoveryPhrase {
  readonly entropyHex: string;
  readonly phrase: string;
  readonly words: readonly string[];
}

/** Deterministic X25519 key pair derived from a BIP-39 recovery phrase via PBKDF2-SHA256. */
export interface RecoveryWrappingKeyPair {
  readonly iterations: number;
  readonly privateKey: CryptoKey;
  readonly publicKey: string;
  readonly salt: string;
}

/** Discriminated outcome of validating and checksum-verifying a 12-word BIP-39 phrase. */
export type ValidateRecoveryPhraseResult =
  | Readonly<{
      entropyHex: string;
      ok: true;
      phrase: string;
      words: readonly string[];
    }>
  | Readonly<{
      badWordIndex?: number;
      ok: false;
      reason: 'checksum-mismatch' | 'invalid-word-count' | 'unknown-word';
    }>;

/** Canonicalizes a recovery phrase using NFKD, lowercase folding, and single-space collapsing. */
export function normalizeRecoveryPhrase(phrase: string): string {
  return phrase.normalize('NFKD').trim().toLowerCase().replace(/\s+/g, ' ');
}

/** Verifies the embedded 2048-word English BIP-39 list against its pinned SHA-256 digest. */
export async function verifyEmbeddedBip39Wordlist(): Promise<boolean> {
  if (BIP39_ENGLISH_WORDS.length !== 2048) return false;
  const canonical = `${BIP39_ENGLISH_WORDS.join('\n')}\n`;
  const digest = await sha256Hex(TEXT_ENCODER.encode(canonical));
  return timingSafeEqualStrings(digest, BIP39_ENGLISH_WORDLIST_SHA256);
}

/** Generates a 12-word BIP-39 recovery phrase from fresh CSPRNG or supplied 16-byte entropy. */
export async function generateRecoveryPhrase(
  entropy?: Uint8Array
): Promise<RecoveryPhrase> {
  const raw = entropy ? new Uint8Array(entropy) : randomBytes(16);
  if (raw.byteLength !== 16) {
    throw new Error(
      'BIP-39 12-word recovery phrase requires exactly 16 bytes of entropy'
    );
  }
  const hash = await sha256Bytes(raw);
  const checksumNibble = hash[0] >>> 4;
  // Pack 128 entropy bits + 4 checksum bits = 132 bits -> 12 x 11-bit indices
  const words: string[] = [];
  let bitBuffer = 0;
  let bitCount = 0;
  for (let i = 0; i < 16; i++) {
    bitBuffer = (bitBuffer << 8) | raw[i];
    bitCount += 8;
    while (bitCount >= 11) {
      bitCount -= 11;
      const idx = (bitBuffer >>> bitCount) & 0x7_ff;
      words.push(BIP39_ENGLISH_WORDS[idx]);
    }
  }
  bitBuffer = (bitBuffer << 4) | checksumNibble;
  bitCount += 4;
  words.push(BIP39_ENGLISH_WORDS[(bitBuffer >>> (bitCount - 11)) & 0x7_ff]);
  return {
    entropyHex: bytesToHex(raw),
    phrase: words.join(' '),
    words,
  };
}

/** Validates word count, BIP-39 membership, and the 4-bit SHA-256 checksum of a 12-word phrase. */
export async function validateRecoveryPhrase(
  phrase: string
): Promise<ValidateRecoveryPhraseResult> {
  const normalized = normalizeRecoveryPhrase(phrase);
  if (!normalized) {
    return { ok: false, reason: 'invalid-word-count' };
  }
  const words = normalized.split(' ');
  if (words.length !== 12) {
    return { ok: false, reason: 'invalid-word-count' };
  }
  const indices: number[] = [];
  for (let i = 0; i < words.length; i++) {
    const idx = BIP39_WORD_INDEX.get(words[i]);
    if (idx === undefined) {
      return { badWordIndex: i, ok: false, reason: 'unknown-word' };
    }
    indices.push(idx);
  }
  // Unpack 12 x 11 = 132 bits -> 16 bytes entropy + 4-bit checksum
  const entropy = new Uint8Array(16);
  let bitBuffer = 0;
  let bitCount = 0;
  let bytePos = 0;
  for (const idx of indices) {
    bitBuffer = (bitBuffer << 11) | idx;
    bitCount += 11;
    while (bitCount >= 8 && bytePos < 16) {
      bitCount -= 8;
      entropy[bytePos] = (bitBuffer >>> bitCount) & 0xff;
      bytePos += 1;
    }
  }
  const providedChecksum = bitBuffer & 0x0f;
  const hash = await sha256Bytes(entropy);
  const expectedChecksum = hash[0] >>> 4;
  if (providedChecksum !== expectedChecksum) {
    return { ok: false, reason: 'checksum-mismatch' };
  }
  return {
    entropyHex: bytesToHex(entropy),
    ok: true,
    phrase: words.join(' '),
    words,
  };
}

/**
 * Derives a deterministic non-extractable X25519 wrapping key pair from a
 * validated 12-word recovery phrase using domain-separated PBKDF2-SHA256.
 */
export async function deriveRecoveryWrappingKeyPair(
  phrase: string,
  options?: Readonly<{ iterations?: number; salt?: Uint8Array }>
): Promise<RecoveryWrappingKeyPair> {
  const validated = await validateRecoveryPhrase(phrase);
  if (!validated.ok) {
    throw new Error(`Invalid recovery phrase: ${validated.reason}`);
  }
  const iterations = options?.iterations ?? DEFAULT_PBKDF2_ITERATIONS;
  if (
    !Number.isInteger(iterations) ||
    iterations < MIN_PBKDF2_ITERATIONS ||
    iterations > MAX_PBKDF2_ITERATIONS
  ) {
    throw new Error(
      `PBKDF2 iterations must be an integer between ${MIN_PBKDF2_ITERATIONS} and ${MAX_PBKDF2_ITERATIONS}`
    );
  }
  const salt = options?.salt ? new Uint8Array(options.salt) : randomBytes(16);
  if (salt.byteLength !== 16) {
    throw new Error('Recovery KDF salt must be exactly 16 bytes');
  }
  const entropyBytes = hexToBytes(validated.entropyHex);
  if (!entropyBytes) {
    throw new Error('Invalid recovery phrase entropy');
  }
  const baseKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(entropyBytes),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const pbkdf2Out = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        hash: 'SHA-256',
        iterations,
        name: 'PBKDF2',
        salt: toArrayBuffer(
          encodeInjectiveFields(['e2ee-recovery-x25519-v1', salt])
        ),
      },
      baseKey,
      256
    )
  );
  const [publicKey, privateKey] = await Promise.all([
    deriveX25519PublicKeyFromSeed(pbkdf2Out),
    importX25519PrivateKeyFromSeed(pbkdf2Out, false),
  ]);
  pbkdf2Out.fill(0);
  return {
    iterations,
    privateKey,
    publicKey,
    salt: bytesToBase64Url(salt),
  };
}
