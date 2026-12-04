// Zero-import pure TypeScript E2EE vault engine (ES2023+DOM, "types": []).
// Byte-identical across MIT registry, Pro @plate-pro/e2ee-vault, and Business @plate-business/security-kernel.

export const BIP39_ENGLISH_WORDLIST_SHA256 =
  '2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda';
export const DEFAULT_PBKDF2_ITERATIONS = 600_000;
export const MIN_PBKDF2_ITERATIONS = 10_000;
export const MAX_PBKDF2_ITERATIONS = 5_000_000;
export const VAULT_ARCHIVE_MAGIC = 'PLATEVAULT1';
export const VAULT_ARCHIVE_CIPHER = 'aes-256-gcm+hkdf-sha256';
export const HARD_MAX_ARCHIVE_BYTES = 16 * 1024 * 1024;
export const MAX_PAIRING_TTL_MS = 5 * 60 * 1000;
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

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder('utf-8', { fatal: true });

// RFC 8410 PKCS#8 prefix for 32-byte X25519 private key seed (OID 1.3.101.110)
const X25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04,
  0x22, 0x04, 0x20,
]);

// 1. Canonical Encoding, Injective Framing & WebCrypto Helpers

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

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

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToBase64Url(bytes: Uint8Array): string {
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

function base64UrlToBytes(input: string): Uint8Array | null {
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

function containsBytes(haystack: Uint8Array, needle: Uint8Array): boolean {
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

function containsBytesAsciiCaseInsensitive(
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

function timingSafeEqualStrings(a: string, b: string): boolean {
  return timingSafeEqualBytes(TEXT_ENCODER.encode(a), TEXT_ENCODER.encode(b));
}

function isAllZero(bytes: Uint8Array): boolean {
  let acc = 0;
  for (const byte of bytes) {
    acc |= byte;
  }
  return acc === 0;
}

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

async function sha256Bytes(data: Uint8Array): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', toArrayBuffer(data));
  return new Uint8Array(digest);
}

async function sha256Hex(data: Uint8Array): Promise<string> {
  return bytesToHex(await sha256Bytes(data));
}

function canonicalJson(value: unknown): string {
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

async function hkdfDeriveAesGcmKey(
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

async function hkdfDeriveBits(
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

async function importX25519PrivateKeyFromSeed(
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

async function deriveX25519PublicKeyFromSeed(
  seed: Uint8Array
): Promise<string> {
  const extractablePriv = await importX25519PrivateKeyFromSeed(seed, true);
  const jwk = await crypto.subtle.exportKey('jwk', extractablePriv);
  if (typeof jwk.x !== 'string' || base64UrlToBytes(jwk.x)?.byteLength !== 32) {
    throw new Error('Failed to derive X25519 public key');
  }
  return jwk.x;
}

async function importX25519PublicKey(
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

async function signEd25519(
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

async function verifyEd25519(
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

// 2. Official BIP-39 12-Word Recovery Phrase & Deterministic X25519 Keypair

export interface RecoveryPhrase {
  readonly entropyHex: string;
  readonly phrase: string;
  readonly words: readonly string[];
}

export interface RecoveryWrappingKeyPair {
  readonly iterations: number;
  readonly privateKey: CryptoKey;
  readonly publicKey: string;
  readonly salt: string;
}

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

export function normalizeRecoveryPhrase(phrase: string): string {
  return phrase.normalize('NFKD').trim().toLowerCase().replace(/\s+/g, ' ');
}

export async function verifyEmbeddedBip39Wordlist(): Promise<boolean> {
  if (BIP39_ENGLISH_WORDS.length !== 2048) return false;
  const canonical = `${BIP39_ENGLISH_WORDS.join('\n')}\n`;
  const digest = await sha256Hex(TEXT_ENCODER.encode(canonical));
  return timingSafeEqualStrings(digest, BIP39_ENGLISH_WORDLIST_SHA256);
}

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

// 3. Matrix-Style Commit-Then-Reveal Ephemeral X25519 SAS & Signed Pairing

export interface E2eePublicDeviceDescriptor {
  readonly agreementPublicKey: string;
  readonly deviceId: string;
  readonly label?: string;
  readonly signingPublicKey: string;
}

export interface PairingOffer {
  readonly createdAt: number;
  readonly docManifestHash: string;
  readonly expiresAt: number;
  readonly initiator: E2eePublicDeviceDescriptor;
  readonly mailboxId: string;
  readonly nonce: string;
  readonly qrUri: string;
  readonly sig: string;
  readonly spaceId: string;
  readonly version: 1;
}

export interface PairingCommitment {
  readonly commitmentSha256: string;
  readonly createdAt: number;
  readonly nonce: string;
  readonly responder: E2eePublicDeviceDescriptor;
  readonly sig: string;
  readonly spaceId: string;
  readonly version: 1;
}

export interface PairingReveal {
  readonly ephemeralPublicKey: string;
  readonly nonce: string;
  readonly role: 'initiator' | 'responder';
  readonly senderDeviceId: string;
  readonly sig: string;
  readonly spaceId: string;
  readonly version: 1;
}

export interface SasEmoji {
  readonly emoji: string;
  readonly label: string;
}

export interface PairingSasResult {
  readonly digits: string;
  readonly emojis: readonly SasEmoji[];
  readonly transcriptSha256: string;
}

export const SAS_EMOJI_TABLE: readonly SasEmoji[] = [
  { emoji: '🐶', label: 'Dog' },
  { emoji: '🐱', label: 'Cat' },
  { emoji: '🦁', label: 'Lion' },
  { emoji: '🐎', label: 'Horse' },
  { emoji: '🦄', label: 'Unicorn' },
  { emoji: '🐷', label: 'Pig' },
  { emoji: '🐘', label: 'Elephant' },
  { emoji: '🐇', label: 'Rabbit' },
  { emoji: '🐼', label: 'Panda' },
  { emoji: '🐓', label: 'Rooster' },
  { emoji: '🐧', label: 'Penguin' },
  { emoji: '🐢', label: 'Turtle' },
  { emoji: '🐟', label: 'Fish' },
  { emoji: '🐙', label: 'Octopus' },
  { emoji: '🦋', label: 'Butterfly' },
  { emoji: '🌷', label: 'Flower' },
  { emoji: '🌳', label: 'Tree' },
  { emoji: '🌵', label: 'Cactus' },
  { emoji: '🍄', label: 'Mushroom' },
  { emoji: '🌏', label: 'Globe' },
  { emoji: '🌙', label: 'Moon' },
  { emoji: '☁️', label: 'Cloud' },
  { emoji: '🔥', label: 'Fire' },
  { emoji: '🍌', label: 'Banana' },
  { emoji: '🍎', label: 'Apple' },
  { emoji: '🍓', label: 'Strawberry' },
  { emoji: '🌽', label: 'Corn' },
  { emoji: '🍕', label: 'Pizza' },
  { emoji: '🎂', label: 'Cake' },
  { emoji: '❤️', label: 'Heart' },
  { emoji: '😀', label: 'Smiley' },
  { emoji: '🤖', label: 'Robot' },
  { emoji: '🎩', label: 'Hat' },
  { emoji: '👓', label: 'Glasses' },
  { emoji: '🔧', label: 'Spanner' },
  { emoji: '🎅', label: 'Santa' },
  { emoji: '👍', label: 'Thumbs Up' },
  { emoji: '☂️', label: 'Umbrella' },
  { emoji: '⌛', label: 'Hourglass' },
  { emoji: '⏰', label: 'Clock' },
  { emoji: '🎁', label: 'Gift' },
  { emoji: '💡', label: 'Light Bulb' },
  { emoji: '📕', label: 'Book' },
  { emoji: '✏️', label: 'Pencil' },
  { emoji: '📎', label: 'Paperclip' },
  { emoji: '✂️', label: 'Scissors' },
  { emoji: '🔒', label: 'Lock' },
  { emoji: '🔑', label: 'Key' },
  { emoji: '🔨', label: 'Hammer' },
  { emoji: '☎️', label: 'Telephone' },
  { emoji: '🏁', label: 'Flag' },
  { emoji: '🚂', label: 'Train' },
  { emoji: '🚲', label: 'Bicycle' },
  { emoji: '✈️', label: 'Aeroplane' },
  { emoji: '🚀', label: 'Rocket' },
  { emoji: '🏆', label: 'Trophy' },
  { emoji: '⚽', label: 'Ball' },
  { emoji: '🎸', label: 'Guitar' },
  { emoji: '🎺', label: 'Trumpet' },
  { emoji: '🔔', label: 'Bell' },
  { emoji: '⚓', label: 'Anchor' },
  { emoji: '🎧', label: 'Headphones' },
  { emoji: '📁', label: 'Folder' },
  { emoji: '📌', label: 'Pin' },
];

function isValidDeviceDescriptor(device: E2eePublicDeviceDescriptor): boolean {
  if (
    !device ||
    typeof device.deviceId !== 'string' ||
    device.deviceId.length === 0 ||
    device.deviceId.includes('|')
  ) {
    return false;
  }
  const sign = base64UrlToBytes(device.signingPublicKey);
  const agree = base64UrlToBytes(device.agreementPublicKey);
  return (
    sign !== null &&
    sign.byteLength === 32 &&
    agree !== null &&
    agree.byteLength === 32 &&
    !isAllZero(agree)
  );
}

export async function computeDocManifestHash(
  docIds: readonly string[]
): Promise<string> {
  const sorted = [...new Set(docIds.filter((id) => id.length > 0))].sort();
  if (sorted.length === 0) {
    throw new Error('At least one non-empty docId is required');
  }
  return sha256Hex(encodeInjectiveFields(['e2ee-doc-manifest-v1', ...sorted]));
}

export async function derivePairingMailboxId(
  pairingSecret: string
): Promise<string> {
  const raw = base64UrlToBytes(pairingSecret);
  if (!raw || raw.byteLength < 16) {
    throw new Error(
      'pairingSecret must be at least 16 base64url-encoded bytes'
    );
  }
  return sha256Hex(
    encodeInjectiveFields(['e2ee-pair-mailbox-v1', pairingSecret])
  );
}

function encodePairingOfferForSig(fields: {
  createdAt: number;
  docManifestHash: string;
  expiresAt: number;
  initiator: E2eePublicDeviceDescriptor;
  mailboxId: string;
  nonce: string;
  spaceId: string;
}): Uint8Array {
  return encodeInjectiveFields([
    'e2ee-pair-offer-v1',
    fields.spaceId,
    fields.docManifestHash,
    fields.mailboxId,
    fields.nonce,
    fields.initiator.deviceId,
    fields.initiator.signingPublicKey,
    fields.initiator.agreementPublicKey,
    String(fields.createdAt),
    String(fields.expiresAt),
  ]);
}

export async function createPairingOffer(options: {
  docIds: readonly string[];
  initiator: E2eePublicDeviceDescriptor;
  initiatorSigningPrivateKey: CryptoKey;
  nonce?: string;
  nowMs?: number;
  pairingSecret?: string;
  spaceId: string;
  ttlMs?: number;
}): Promise<Readonly<{ offer: PairingOffer; pairingSecret: string }>> {
  if (!options.spaceId || options.spaceId.includes('|')) {
    throw new Error('Invalid spaceId for pairing offer');
  }
  if (!isValidDeviceDescriptor(options.initiator)) {
    throw new Error('Invalid initiator device descriptor');
  }
  const ttlMs = options.ttlMs ?? MAX_PAIRING_TTL_MS;
  if (!Number.isInteger(ttlMs) || ttlMs < 1000 || ttlMs > MAX_PAIRING_TTL_MS) {
    throw new Error(
      `Pairing TTL must be between 1000 and ${MAX_PAIRING_TTL_MS} ms`
    );
  }
  const createdAt = options.nowMs ?? Date.now();
  const expiresAt = createdAt + ttlMs;
  const nonce = options.nonce ?? bytesToBase64Url(randomBytes(16));
  if ((base64UrlToBytes(nonce)?.byteLength ?? 0) < 16) {
    throw new Error('Pairing nonce must be at least 16 base64url bytes');
  }
  const pairingSecret =
    options.pairingSecret ?? bytesToBase64Url(randomBytes(32));
  const [mailboxId, docManifestHash] = await Promise.all([
    derivePairingMailboxId(pairingSecret),
    computeDocManifestHash(options.docIds),
  ]);
  const sig = await signEd25519(
    options.initiatorSigningPrivateKey,
    encodePairingOfferForSig({
      createdAt,
      docManifestHash,
      expiresAt,
      initiator: options.initiator,
      mailboxId,
      nonce,
      spaceId: options.spaceId,
    })
  );
  // Fixed-size compact pipe-delimited URI (fits well within QR Version 12-14 EC-M)
  const qrUri = [
    'e2ee-pair:1',
    options.spaceId,
    pairingSecret,
    nonce,
    docManifestHash,
    options.initiator.deviceId,
    options.initiator.signingPublicKey,
    options.initiator.agreementPublicKey,
    String(createdAt),
    String(expiresAt),
    sig,
  ].join('|');

  return {
    offer: {
      createdAt,
      docManifestHash,
      expiresAt,
      initiator: {
        agreementPublicKey: options.initiator.agreementPublicKey,
        deviceId: options.initiator.deviceId,
        label: options.initiator.label,
        signingPublicKey: options.initiator.signingPublicKey,
      },
      mailboxId,
      nonce,
      qrUri,
      sig,
      spaceId: options.spaceId,
      version: 1,
    },
    pairingSecret,
  };
}

export async function parseAndVerifyPairingOffer(
  raw: string,
  nowMs: number = Date.now()
): Promise<
  | Readonly<{ offer: PairingOffer; ok: true; pairingSecret?: string }>
  | Readonly<{
      ok: false;
      reason:
        | 'expired'
        | 'invalid-field'
        | 'invalid-format'
        | 'invalid-signature';
    }>
> {
  const trimmed = raw.trim();
  let offer: PairingOffer;
  let pairingSecret: string | undefined;

  if (trimmed.startsWith('e2ee-pair:1|')) {
    const parts = trimmed.split('|');
    if (parts.length !== 11) {
      return { ok: false, reason: 'invalid-format' };
    }
    const [
      ,
      spaceId,
      secret,
      nonce,
      docManifestHash,
      deviceId,
      signingPublicKey,
      agreementPublicKey,
      createdAtRaw,
      expiresAtRaw,
      sig,
    ] = parts as [
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    const createdAt = Number(createdAtRaw);
    const expiresAt = Number(expiresAtRaw);
    if (
      !Number.isSafeInteger(createdAt) ||
      !Number.isSafeInteger(expiresAt) ||
      !spaceId ||
      !/^[0-9a-f]{64}$/.test(docManifestHash) ||
      (base64UrlToBytes(secret)?.byteLength ?? 0) < 16
    ) {
      return { ok: false, reason: 'invalid-field' };
    }
    const mailboxId = await derivePairingMailboxId(secret);
    pairingSecret = secret;
    offer = {
      createdAt,
      docManifestHash,
      expiresAt,
      initiator: { agreementPublicKey, deviceId, signingPublicKey },
      mailboxId,
      nonce,
      qrUri: trimmed,
      sig,
      spaceId,
      version: 1,
    };
  } else {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return { ok: false, reason: 'invalid-format' };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, reason: 'invalid-format' };
    }
    const rec = parsed as Record<string, unknown>;
    if (
      rec.version !== 1 ||
      typeof rec.spaceId !== 'string' ||
      rec.spaceId.length === 0 ||
      rec.spaceId.includes('|') ||
      typeof rec.docManifestHash !== 'string' ||
      typeof rec.mailboxId !== 'string' ||
      typeof rec.nonce !== 'string' ||
      typeof rec.sig !== 'string' ||
      typeof rec.createdAt !== 'number' ||
      typeof rec.expiresAt !== 'number' ||
      !rec.initiator ||
      typeof rec.initiator !== 'object'
    ) {
      return { ok: false, reason: 'invalid-field' };
    }
    offer = rec as unknown as PairingOffer;
  }

  if (
    !isValidDeviceDescriptor(offer.initiator) ||
    !/^[0-9a-f]{64}$/.test(offer.docManifestHash) ||
    !/^[0-9a-f]{64}$/.test(offer.mailboxId) ||
    (base64UrlToBytes(offer.nonce)?.byteLength ?? 0) < 16 ||
    offer.expiresAt <= offer.createdAt ||
    offer.expiresAt - offer.createdAt > MAX_PAIRING_TTL_MS
  ) {
    return { ok: false, reason: 'invalid-field' };
  }
  if (nowMs >= offer.expiresAt) {
    return { ok: false, reason: 'expired' };
  }
  const sigOk = await verifyEd25519(
    offer.initiator.signingPublicKey,
    encodePairingOfferForSig(offer),
    offer.sig
  );
  if (!sigOk) {
    return { ok: false, reason: 'invalid-signature' };
  }
  return pairingSecret
    ? { offer, ok: true, pairingSecret }
    : { offer, ok: true };
}

export async function generateEphemeralPairingKeyPair(): Promise<
  Readonly<{ privateKey: CryptoKey; publicKey: string }>
> {
  const kp = await crypto.subtle.generateKey('X25519', false, ['deriveBits']);
  if (!('publicKey' in kp)) {
    throw new Error('Expected X25519 key pair');
  }
  const rawPub = new Uint8Array(
    await crypto.subtle.exportKey('raw', kp.publicKey)
  );
  return {
    privateKey: kp.privateKey,
    publicKey: bytesToBase64Url(rawPub),
  };
}

async function computePairingCommitmentDigest(fields: {
  nonce: string;
  responder: E2eePublicDeviceDescriptor;
  responderEphemeralPublicKey: string;
  spaceId: string;
}): Promise<string> {
  return sha256Hex(
    encodeInjectiveFields([
      'e2ee-pair-commit-v1',
      fields.spaceId,
      fields.nonce,
      fields.responder.deviceId,
      fields.responder.signingPublicKey,
      fields.responder.agreementPublicKey,
      fields.responderEphemeralPublicKey,
    ])
  );
}

function encodePairingCommitmentForSig(fields: {
  commitmentSha256: string;
  createdAt: number;
  nonce: string;
  responder: E2eePublicDeviceDescriptor;
  spaceId: string;
}): Uint8Array {
  return encodeInjectiveFields([
    'e2ee-pair-commit-sig-v1',
    fields.spaceId,
    fields.nonce,
    fields.responder.deviceId,
    fields.responder.signingPublicKey,
    fields.responder.agreementPublicKey,
    fields.commitmentSha256,
    String(fields.createdAt),
  ]);
}

export async function createPairingCommitment(options: {
  nowMs?: number;
  offer: PairingOffer;
  responder: E2eePublicDeviceDescriptor;
  responderEphemeralPublicKey: string;
  responderSigningPrivateKey: CryptoKey;
}): Promise<PairingCommitment> {
  if (!isValidDeviceDescriptor(options.responder)) {
    throw new Error('Invalid responder device descriptor');
  }
  if (
    (base64UrlToBytes(options.responderEphemeralPublicKey)?.byteLength ?? 0) !==
    32
  ) {
    throw new Error('Invalid responder ephemeral X25519 public key');
  }
  const createdAt = options.nowMs ?? Date.now();
  const commitmentSha256 = await computePairingCommitmentDigest({
    nonce: options.offer.nonce,
    responder: options.responder,
    responderEphemeralPublicKey: options.responderEphemeralPublicKey,
    spaceId: options.offer.spaceId,
  });
  const sig = await signEd25519(
    options.responderSigningPrivateKey,
    encodePairingCommitmentForSig({
      commitmentSha256,
      createdAt,
      nonce: options.offer.nonce,
      responder: options.responder,
      spaceId: options.offer.spaceId,
    })
  );
  return {
    commitmentSha256,
    createdAt,
    nonce: options.offer.nonce,
    responder: {
      agreementPublicKey: options.responder.agreementPublicKey,
      deviceId: options.responder.deviceId,
      label: options.responder.label,
      signingPublicKey: options.responder.signingPublicKey,
    },
    sig,
    spaceId: options.offer.spaceId,
    version: 1,
  };
}

function encodePairingRevealForSig(fields: {
  ephemeralPublicKey: string;
  nonce: string;
  role: 'initiator' | 'responder';
  senderDeviceId: string;
  spaceId: string;
}): Uint8Array {
  return encodeInjectiveFields([
    'e2ee-pair-reveal-v1',
    fields.role,
    fields.spaceId,
    fields.nonce,
    fields.senderDeviceId,
    fields.ephemeralPublicKey,
  ]);
}

export async function createPairingReveal(options: {
  ephemeralPublicKey: string;
  nonce: string;
  role: 'initiator' | 'responder';
  senderDeviceId: string;
  signingPrivateKey: CryptoKey;
  spaceId: string;
}): Promise<PairingReveal> {
  if ((base64UrlToBytes(options.ephemeralPublicKey)?.byteLength ?? 0) !== 32) {
    throw new Error('Invalid ephemeral X25519 public key');
  }
  const sig = await signEd25519(
    options.signingPrivateKey,
    encodePairingRevealForSig(options)
  );
  return {
    ephemeralPublicKey: options.ephemeralPublicKey,
    nonce: options.nonce,
    role: options.role,
    senderDeviceId: options.senderDeviceId,
    sig,
    spaceId: options.spaceId,
    version: 1,
  };
}

export async function deriveEphemeralSharedSecret(
  localEphemeralPrivateKey: CryptoKey,
  remoteEphemeralPublicKey: string
): Promise<Uint8Array> {
  const remoteKey = await importX25519PublicKey(remoteEphemeralPublicKey);
  if (!remoteKey) {
    throw new Error('Invalid remote ephemeral X25519 public key');
  }
  const bits = await crypto.subtle.deriveBits(
    { name: 'X25519', public: remoteKey },
    localEphemeralPrivateKey,
    256
  );
  const secret = new Uint8Array(bits);
  if (secret.byteLength !== 32 || isAllZero(secret)) {
    throw new Error('Invalid low-order X25519 shared secret');
  }
  return secret;
}

export async function derivePairingSas(options: {
  commitment: PairingCommitment;
  initiatorReveal: PairingReveal;
  offer: PairingOffer;
  responderReveal: PairingReveal;
  sharedSecret: Uint8Array;
}): Promise<
  | Readonly<{ ok: true; sas: PairingSasResult }>
  | Readonly<{
      ok: false;
      reason:
        | 'commitment-mismatch'
        | 'invalid-signature'
        | 'mismatched-transcript'
        | 'reflection';
    }>
> {
  const { commitment, initiatorReveal, offer, responderReveal, sharedSecret } =
    options;

  if (
    sharedSecret.byteLength !== 32 ||
    isAllZero(sharedSecret) ||
    !isValidDeviceDescriptor(offer.initiator) ||
    !isValidDeviceDescriptor(commitment.responder)
  ) {
    return { ok: false, reason: 'mismatched-transcript' };
  }

  // Reject self-reflection (same deviceId, identity key, or ephemeral key)
  if (
    offer.initiator.deviceId === commitment.responder.deviceId ||
    offer.initiator.signingPublicKey ===
      commitment.responder.signingPublicKey ||
    offer.initiator.agreementPublicKey ===
      commitment.responder.agreementPublicKey ||
    initiatorReveal.ephemeralPublicKey === responderReveal.ephemeralPublicKey
  ) {
    return { ok: false, reason: 'reflection' };
  }

  // Verify transcript coherence
  if (
    commitment.spaceId !== offer.spaceId ||
    commitment.nonce !== offer.nonce ||
    initiatorReveal.role !== 'initiator' ||
    responderReveal.role !== 'responder' ||
    initiatorReveal.spaceId !== offer.spaceId ||
    responderReveal.spaceId !== offer.spaceId ||
    initiatorReveal.nonce !== offer.nonce ||
    responderReveal.nonce !== offer.nonce ||
    initiatorReveal.senderDeviceId !== offer.initiator.deviceId ||
    responderReveal.senderDeviceId !== commitment.responder.deviceId
  ) {
    return { ok: false, reason: 'mismatched-transcript' };
  }

  // Verify all 4 Ed25519 signatures over canonical payloads
  const [offerSigOk, commitSigOk, initRevealSigOk, respRevealSigOk] =
    await Promise.all([
      verifyEd25519(
        offer.initiator.signingPublicKey,
        encodePairingOfferForSig(offer),
        offer.sig
      ),
      verifyEd25519(
        commitment.responder.signingPublicKey,
        encodePairingCommitmentForSig(commitment),
        commitment.sig
      ),
      verifyEd25519(
        offer.initiator.signingPublicKey,
        encodePairingRevealForSig(initiatorReveal),
        initiatorReveal.sig
      ),
      verifyEd25519(
        commitment.responder.signingPublicKey,
        encodePairingRevealForSig(responderReveal),
        responderReveal.sig
      ),
    ]);

  if (!offerSigOk || !commitSigOk || !initRevealSigOk || !respRevealSigOk) {
    return { ok: false, reason: 'invalid-signature' };
  }

  // Verify commit-then-reveal binding (responder committed before seeing initiator's ephemeral key)
  const expectedCommitment = await computePairingCommitmentDigest({
    nonce: offer.nonce,
    responder: commitment.responder,
    responderEphemeralPublicKey: responderReveal.ephemeralPublicKey,
    spaceId: offer.spaceId,
  });
  if (
    !timingSafeEqualStrings(expectedCommitment, commitment.commitmentSha256)
  ) {
    return { ok: false, reason: 'commitment-mismatch' };
  }

  // Transcript preserves distinct initiator vs responder roles and excludes mutable label
  const transcriptBytes = encodeInjectiveFields([
    'e2ee-pair-sas-transcript-v1',
    offer.spaceId,
    offer.docManifestHash,
    offer.nonce,
    offer.initiator.deviceId,
    offer.initiator.signingPublicKey,
    offer.initiator.agreementPublicKey,
    initiatorReveal.ephemeralPublicKey,
    commitment.responder.deviceId,
    commitment.responder.signingPublicKey,
    commitment.responder.agreementPublicKey,
    responderReveal.ephemeralPublicKey,
  ]);
  const transcriptSha256 = await sha256Hex(transcriptBytes);
  const transcriptHashBytes = hexToBytes(transcriptSha256);
  if (!transcriptHashBytes) {
    return { ok: false, reason: 'mismatched-transcript' };
  }
  // 9 bytes: 42 bits (7 emojis) + 20 bits (6 digits) + 10 spare
  const sasBytes = await hkdfDeriveBits(
    sharedSecret,
    transcriptHashBytes,
    TEXT_ENCODER.encode('e2ee-sas-v1'),
    72
  );

  // Extract 7 x 6-bit indices (42 bits) -> 7 Matrix-aligned emojis
  const emojis: SasEmoji[] = [];
  let bitPos = 0;
  for (let i = 0; i < 7; i++) {
    let val = 0;
    for (let b = 0; b < 6; b++) {
      const byteIdx = Math.floor(bitPos / 8);
      const shift = 7 - (bitPos % 8);
      val = (val << 1) | ((sasBytes[byteIdx] >>> shift) & 1);
      bitPos += 1;
    }
    emojis.push(SAS_EMOJI_TABLE[val]);
  }
  const rawNum =
    ((sasBytes[5] & 0x03) << 18) |
    (sasBytes[6] << 10) |
    (sasBytes[7] << 2) |
    (sasBytes[8] >>> 6);
  const sixDigits = String(rawNum % 1_000_000).padStart(6, '0');
  const digits = `${sixDigits.slice(0, 3)}-${sixDigits.slice(3)}`;

  return {
    ok: true,
    sas: { digits, emojis, transcriptSha256 },
  };
}

// 4. Pure-TS QR Code Encoder (ISO/IEC 18004 Versions 1-20, EC-L/M, GF 0x11d)

export class QrCapacityError extends Error {
  override readonly name = 'QrCapacityError';
  readonly byteLength: number;
  readonly maxBytes: number;
  constructor(byteLength: number, maxBytes: number) {
    super(
      `QR payload (${byteLength} bytes) exceeds maximum capacity (${maxBytes} bytes)`
    );
    this.byteLength = byteLength;
    this.maxBytes = maxBytes;
  }
}

export interface QrMatrix {
  readonly ecLevel: 'L' | 'M';
  readonly modules: ReadonlyArray<readonly boolean[]>;
  readonly size: number;
  readonly version: number;
}

// ISO/IEC 18004 Table 9 EC block specs for Versions 1..20: [ecPerBlock, g1Count, g1Data, g2Count, g2Data]
type QrEcSpec = readonly [number, number, number, number, number];

const QR_EC_TABLE_L: readonly QrEcSpec[] = [
  [7, 1, 19, 0, 0],
  [10, 1, 34, 0, 0],
  [15, 1, 55, 0, 0],
  [20, 1, 80, 0, 0],
  [26, 1, 108, 0, 0],
  [18, 2, 68, 0, 0],
  [20, 2, 78, 0, 0],
  [24, 2, 97, 0, 0],
  [30, 2, 116, 0, 0],
  [18, 2, 68, 2, 69],
  [20, 4, 81, 0, 0],
  [24, 2, 92, 2, 93],
  [26, 4, 107, 0, 0],
  [30, 3, 115, 1, 116],
  [22, 5, 87, 1, 88],
  [24, 5, 98, 1, 99],
  [28, 1, 107, 5, 108],
  [30, 5, 120, 1, 121],
  [28, 3, 113, 4, 114],
  [28, 3, 107, 5, 108],
];

const QR_EC_TABLE_M: readonly QrEcSpec[] = [
  [10, 1, 16, 0, 0],
  [16, 1, 28, 0, 0],
  [26, 1, 44, 0, 0],
  [18, 2, 32, 0, 0],
  [24, 2, 43, 0, 0],
  [16, 4, 27, 0, 0],
  [18, 4, 31, 0, 0],
  [22, 2, 38, 2, 39],
  [22, 3, 36, 2, 37],
  [26, 4, 43, 1, 44],
  [30, 1, 50, 4, 51],
  [22, 6, 36, 2, 37],
  [22, 8, 37, 1, 38],
  [24, 4, 40, 5, 41],
  [24, 5, 41, 5, 42],
  [28, 7, 45, 3, 46],
  [28, 10, 46, 1, 47],
  [26, 9, 43, 4, 44],
  [26, 3, 44, 11, 45],
  [26, 3, 41, 13, 42],
];

const QR_ALIGN_POSITIONS: ReadonlyArray<readonly number[]> = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
  [6, 30, 58, 86],
  [6, 34, 62, 90],
];

// Separate GF(256) with QR polynomial 0x11d (never shared with Shamir's 0x11b)
function qrGfMul(a: number, b: number): number {
  let x = a & 0xff;
  let y = b & 0xff;
  let result = 0;
  for (let i = 0; i < 8; i++) {
    if ((y & 1) !== 0) result ^= x;
    const carry = x & 0x80;
    x = (x << 1) & 0xff;
    if (carry !== 0) x ^= 0x1d;
    y >>>= 1;
  }
  return result;
}

function qrRsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  let root = 1;
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= qrGfMul(poly[j], root);
    }
    poly = next;
    root = qrGfMul(root, 2);
  }
  return poly;
}

function qrRsComputeRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = qrRsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    for (let j = 0; j < ecCount - 1; j++) {
      rem[j] = rem[j + 1] ^ qrGfMul(gen[j + 1], factor);
    }
    rem[ecCount - 1] = qrGfMul(gen[ecCount], factor);
  }
  return rem;
}

function qrSelectVersion(byteLen: number, ecLevel: 'L' | 'M'): number {
  const table = ecLevel === 'M' ? QR_EC_TABLE_M : QR_EC_TABLE_L;
  let maxCap = 0;
  for (let v = 1; v <= table.length; v++) {
    const [, g1c, g1d, g2c, g2d] = table[v - 1];
    const totalDataBytes = g1c * g1d + g2c * g2d;
    const headerBits = 4 + (v <= 9 ? 8 : 16);
    const maxDataBytes = Math.floor((totalDataBytes * 8 - headerBits) / 8);
    maxCap = maxDataBytes;
    if (byteLen <= maxDataBytes) return v;
  }
  throw new QrCapacityError(byteLen, maxCap);
}

function qrFormatBits(ecLevel: 'L' | 'M', mask: number): number {
  // Format indicator: L = 01, M = 00
  const data = ((ecLevel === 'M' ? 0 : 1) << 3) | (mask & 7);
  let rem = data;
  for (let i = 0; i < 10; i++) {
    rem = (rem << 1) ^ (((rem >>> 9) & 1) * 0x5_37);
  }
  return ((data << 10) | rem) ^ 0x54_12;
}

function qrVersionBits(version: number): number {
  let rem = version;
  for (let i = 0; i < 12; i++) {
    rem = (rem << 1) ^ (((rem >>> 11) & 1) * 0x1f_25);
  }
  return (version << 12) | rem;
}

function qrMaskCondition(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0: {
      return (row + col) % 2 === 0;
    }
    case 1: {
      return row % 2 === 0;
    }
    case 2: {
      return col % 3 === 0;
    }
    case 3: {
      return (row + col) % 3 === 0;
    }
    case 4: {
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    }
    case 5: {
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    }
    case 6: {
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    }
    default: {
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    }
  }
}

function qrPenaltyScore(grid: boolean[][]): number {
  const n = grid.length;
  let penalty = 0;
  // Rule 1: runs of >= 5
  for (let r = 0; r < n; r++) {
    let runLen = 1;
    for (let c = 1; c < n; c++) {
      if (grid[r][c] === grid[r][c - 1]) {
        runLen += 1;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runLen = 1;
      }
    }
  }
  for (let c = 0; c < n; c++) {
    let runLen = 1;
    for (let r = 1; r < n; r++) {
      if (grid[r][c] === grid[r - 1][c]) {
        runLen += 1;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runLen = 1;
      }
    }
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = grid[r][c];
      if (
        v === grid[r][c + 1] &&
        v === grid[r + 1][c] &&
        v === grid[r + 1][c + 1]
      ) {
        penalty += 3;
      }
    }
  }
  // Rule 4: dark module balance
  let dark = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (grid[r][c]) dark += 1;
    }
  }
  const k = Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5);
  penalty += k * 10;
  return penalty;
}

export function encodeQrMatrix(
  text: string,
  ecLevel: 'L' | 'M' = 'M'
): QrMatrix {
  const bytes = TEXT_ENCODER.encode(text);
  const version = qrSelectVersion(bytes.length, ecLevel);
  const size = 17 + version * 4;
  const spec = (ecLevel === 'M' ? QR_EC_TABLE_M : QR_EC_TABLE_L)[version - 1];
  const [ecPerBlock, g1Count, g1Data, g2Count, g2Data] = spec;
  const totalDataBytes = g1Count * g1Data + g2Count * g2Data;

  // Build bit stream: mode 0100 (byte), 8- or 16-bit char count, payload, terminator, pad bytes
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1);
    }
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (const byte of bytes) {
    pushBits(byte, 8);
  }
  const totalDataBits = totalDataBytes * 8;
  const terminatorLen = Math.min(4, totalDataBits - bits.length);
  pushBits(0, terminatorLen);
  while (bits.length % 8 !== 0) bits.push(0);
  const dataCodewords = new Uint8Array(totalDataBytes);
  for (let i = 0; i < bits.length / 8; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
    dataCodewords[i] = b;
  }
  let padToggle = true;
  for (let i = bits.length / 8; i < totalDataBytes; i++) {
    dataCodewords[i] = padToggle ? 0xec : 0x11;
    padToggle = !padToggle;
  }

  // Split into RS blocks & interleave
  const blocks: Array<{ data: Uint8Array; ec: Uint8Array }> = [];
  let offset = 0;
  for (let i = 0; i < g1Count; i++) {
    const slice = dataCodewords.subarray(offset, offset + g1Data);
    offset += g1Data;
    blocks.push({ data: slice, ec: qrRsComputeRemainder(slice, ecPerBlock) });
  }
  for (let i = 0; i < g2Count; i++) {
    const slice = dataCodewords.subarray(offset, offset + g2Data);
    offset += g2Data;
    blocks.push({ data: slice, ec: qrRsComputeRemainder(slice, ecPerBlock) });
  }
  const maxDataLen = Math.max(g1Data, g2Data);
  const interleaved: number[] = [];
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of blocks) {
      if (i < block.data.length) interleaved.push(block.data[i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const block of blocks) {
      interleaved.push(block.ec[i]);
    }
  }

  // Place function patterns
  const base: boolean[][] = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => false)
  );
  const isFn: boolean[][] = Array.from({ length: size }, () =>
    Array.from({ length: size }, () => false)
  );
  const setFn = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    base[r][c] = dark;
    isFn[r][c] = true;
  };

  // Finder patterns + separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || c < 0 || r >= size || c >= size) continue;
        const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
        setFn(r, c, dist !== 2 && dist !== 4);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const alignCoords = QR_ALIGN_POSITIONS[version - 1];
  for (const ar of alignCoords) {
    for (const ac of alignCoords) {
      if (isFn[ar][ac]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFn(ar + dr, ac + dc, dist !== 1);
        }
      }
    }
  }

  // Reserve format info + dark module
  for (let i = 0; i <= 8; i++) {
    if (!isFn[8][i]) setFn(8, i, false);
    if (!isFn[i][8]) setFn(i, 8, false);
  }
  for (let i = 0; i < 8; i++) {
    setFn(8, size - 1 - i, false);
    setFn(size - 1 - i, 8, false);
  }
  setFn(size - 8, 8, true);

  // Version info (Versions 7..20)
  if (version >= 7) {
    const vBits = qrVersionBits(version);
    for (let i = 0; i < 18; i++) {
      const dark = ((vBits >>> i) & 1) !== 0;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFn(a, b, dark);
      setFn(b, a, dark);
    }
  }

  // Zig-zag codeword placement
  let bitIdx = 0;
  const totalBits = interleaved.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let vert = 0; vert < size; vert++) {
      const r = upward ? size - 1 - vert : vert;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (isFn[r][c]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          dark = ((interleaved[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) !== 0;
          bitIdx += 1;
        }
        base[r][c] = dark;
      }
    }
  }

  // ISO/IEC 18004 Fig. 25 format placement in grid[row][col] (MSB = bit 14, LSB = bit 0)
  const writeFormat = (grid: boolean[][], fmt: number) => {
    for (let i = 0; i <= 5; i++) grid[8][i] = ((fmt >>> (14 - i)) & 1) !== 0;
    grid[8][7] = ((fmt >>> 8) & 1) !== 0;
    grid[8][8] = ((fmt >>> 7) & 1) !== 0;
    grid[7][8] = ((fmt >>> 6) & 1) !== 0;
    for (let i = 0; i <= 5; i++) grid[i][8] = ((fmt >>> i) & 1) !== 0;
    for (let i = 0; i < 7; i++) {
      grid[size - 1 - i][8] = ((fmt >>> (14 - i)) & 1) !== 0;
    }
    grid[size - 8][8] = true;
    for (let i = 0; i < 8; i++) {
      grid[8][size - 8 + i] = ((fmt >>> (7 - i)) & 1) !== 0;
    }
  };

  // Pick lowest-penalty mask
  let bestMask = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestGrid: boolean[][] = base;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.map((row, r) =>
      row.map((val, c) =>
        isFn[r][c] ? val : val !== qrMaskCondition(mask, r, c)
      )
    );
    writeFormat(candidate, qrFormatBits(ecLevel, mask));
    const score = qrPenaltyScore(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      bestGrid = candidate;
    }
  }
  void bestMask;
  return { ecLevel, modules: bestGrid, size, version };
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{5})?$/;

export function renderQrSvg(
  text: string,
  options?: Readonly<{
    bg?: string;
    ecLevel?: 'L' | 'M';
    fg?: string;
    margin?: number;
    size?: number;
  }>
): string {
  const fg = options?.fg ?? '#09090b';
  const bg = options?.bg ?? '#ffffff';
  if (!HEX_COLOR_RE.test(fg) || !HEX_COLOR_RE.test(bg)) {
    throw new Error('QR SVG fg and bg must be strict hex colors');
  }
  const margin = options?.margin ?? 4;
  if (!Number.isInteger(margin) || margin < 0 || margin > 16) {
    throw new Error('QR SVG margin must be an integer between 0 and 16');
  }
  const sizePx = options?.size ?? 192;
  if (!Number.isInteger(sizePx) || sizePx < 32 || sizePx > 2048) {
    throw new Error('QR SVG size must be an integer between 32 and 2048');
  }
  const matrix = encodeQrMatrix(text, options?.ecLevel ?? 'M');
  const viewSize = matrix.size + margin * 2;
  const parts: string[] = [];
  for (let r = 0; r < matrix.size; r++) {
    for (let c = 0; c < matrix.size; c++) {
      if (matrix.modules[r][c]) {
        parts.push(`M${c + margin},${r + margin}h1v1h-1z`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewSize} ${viewSize}" width="${sizePx}" height="${sizePx}" role="img" aria-label="QR code" shape-rendering="crispEdges"><rect width="${viewSize}" height="${viewSize}" fill="${bg}"/><path d="${parts.join('')}" fill="${fg}"/></svg>`;
}

// 5. Pure-TS GF(256) (0x11b) Shamir M-of-N Secret Sharing & Trustee Wrapping

export interface EscrowShare {
  readonly commitmentSha256: string;
  readonly escrowId: string;
  readonly index: number;
  readonly shareCommitmentSha256: string;
  readonly shareData: string;
  readonly threshold: number;
  readonly totalShares: number;
  readonly trusteeId?: string;
  readonly version: 1;
}

export interface WrappedEscrowShare {
  readonly commitmentSha256: string;
  readonly ephemeralPublicKey: string;
  readonly escrowId: string;
  readonly index: number;
  readonly iv: string;
  readonly recipientPublicKey: string;
  readonly salt: string;
  readonly shareCommitmentSha256: string;
  readonly spaceId: string;
  readonly threshold: number;
  readonly totalShares: number;
  readonly trusteeId: string;
  readonly version: 1;
  readonly wrappedShare: string;
}

export interface EscrowKeyBundle {
  readonly commitmentSha256: string;
  readonly escrowId: string;
  readonly escrowPublicKey: string;
  readonly shares: readonly EscrowShare[];
  readonly threshold: number;
  readonly totalShares: number;
}

export type CombineEscrowSharesResult =
  | Readonly<{
      commitmentSha256: string;
      escrowId: string;
      ok: true;
      secret: Uint8Array;
    }>
  | Readonly<{
      badShareIndexes?: readonly number[];
      ok: false;
      reason:
        | 'commitment-mismatch'
        | 'duplicate-index'
        | 'insufficient-shares'
        | 'invalid-share'
        | 'mismatched-metadata';
    }>;

// Constant-loop bitwise GF(256) multiply under Rijndael polynomial 0x11b
function shamirGfMul(a: number, b: number): number {
  let x = a & 0xff;
  let y = b & 0xff;
  let result = 0;
  for (let i = 0; i < 8; i++) {
    const mask = -(y & 1);
    result ^= x & mask;
    const hi = -((x >>> 7) & 1);
    x = ((x << 1) ^ (0x1b & hi)) & 0xff;
    y >>>= 1;
  }
  return result;
}

function shamirGfPow(base: number, exp: number): number {
  let result = 1;
  let b = base & 0xff;
  let e = exp;
  while (e > 0) {
    if ((e & 1) !== 0) result = shamirGfMul(result, b);
    b = shamirGfMul(b, b);
    e >>>= 1;
  }
  return result;
}

function shamirGfInv(a: number): number {
  if ((a & 0xff) === 0) throw new Error('GF(256) division by zero');
  return shamirGfPow(a, 254);
}

function shamirEvalPoly(coeffs: Uint8Array, x: number): number {
  let acc = 0;
  for (let i = coeffs.length - 1; i >= 0; i--) {
    acc = shamirGfMul(acc, x) ^ coeffs[i];
  }
  return acc;
}

function shamirLagrangeAtX(
  xs: readonly number[],
  ys: readonly number[],
  targetX: number
): number {
  let result = 0;
  for (let i = 0; i < xs.length; i++) {
    let num = 1;
    let den = 1;
    for (let j = 0; j < xs.length; j++) {
      if (i === j) continue;
      num = shamirGfMul(num, targetX ^ xs[j]);
      den = shamirGfMul(den, xs[i] ^ xs[j]);
    }
    const lagrange = shamirGfMul(num, shamirGfInv(den));
    result ^= shamirGfMul(ys[i], lagrange);
  }
  return result;
}

async function computeEscrowRootCommitment(options: {
  escrowId: string;
  secret: Uint8Array;
  threshold: number;
  totalShares: number;
}): Promise<string> {
  return sha256Hex(
    encodeInjectiveFields([
      'e2ee-escrow-commit-v1',
      options.escrowId,
      String(options.threshold),
      String(options.totalShares),
      options.secret,
    ])
  );
}

async function computeEscrowShareCommitment(options: {
  escrowId: string;
  index: number;
  shareBytes: Uint8Array;
  threshold: number;
  totalShares: number;
}): Promise<string> {
  return sha256Hex(
    encodeInjectiveFields([
      'e2ee-escrow-share-v1',
      options.escrowId,
      String(options.index),
      String(options.threshold),
      String(options.totalShares),
      options.shareBytes,
    ])
  );
}

export async function splitEscrowSecret(options: {
  escrowId: string;
  secret: Uint8Array;
  threshold: number;
  totalShares: number;
  trusteeIds?: readonly string[];
}): Promise<
  Readonly<{
    commitmentSha256: string;
    escrowId: string;
    shares: readonly EscrowShare[];
    threshold: number;
    totalShares: number;
  }>
> {
  const { escrowId, secret, threshold, totalShares, trusteeIds } = options;
  if (!escrowId || escrowId.trim().length === 0) {
    throw new Error('escrowId is required');
  }
  if (secret.byteLength !== 32) {
    throw new Error('Escrow secret must be exactly 32 bytes');
  }
  if (
    !Number.isInteger(threshold) ||
    !Number.isInteger(totalShares) ||
    threshold < 2 ||
    threshold > totalShares ||
    totalShares > 255
  ) {
    throw new Error(
      'Escrow threshold/totalShares must satisfy 2 <= M <= N <= 255'
    );
  }
  if (trusteeIds !== undefined) {
    if (trusteeIds.length !== totalShares) {
      throw new Error('trusteeIds length must match totalShares');
    }
    const seen = new Set<string>();
    for (const tid of trusteeIds) {
      const norm = tid.trim();
      if (!norm || seen.has(norm)) {
        throw new Error('trusteeIds must be unique non-empty strings');
      }
      seen.add(norm);
    }
  }

  const commitmentSha256 = await computeEscrowRootCommitment({
    escrowId,
    secret,
    threshold,
    totalShares,
  });

  const shareBuffers = Array.from(
    { length: totalShares },
    () => new Uint8Array(secret.byteLength)
  );
  const coeffs = new Uint8Array(threshold);
  for (let byteIdx = 0; byteIdx < secret.byteLength; byteIdx++) {
    coeffs[0] = secret[byteIdx] ?? 0;
    if (threshold > 1) {
      crypto.getRandomValues(coeffs.subarray(1));
    }
    for (let s = 0; s < totalShares; s++) {
      shareBuffers[s][byteIdx] = shamirEvalPoly(coeffs, s + 1);
    }
  }
  coeffs.fill(0);

  const shares: EscrowShare[] = [];
  for (let s = 0; s < totalShares; s++) {
    const index = s + 1;
    const shareBytes = shareBuffers[s];
    const shareCommitmentSha256 = await computeEscrowShareCommitment({
      escrowId,
      index,
      shareBytes,
      threshold,
      totalShares,
    });
    const base: EscrowShare = {
      commitmentSha256,
      escrowId,
      index,
      shareCommitmentSha256,
      shareData: bytesToBase64Url(shareBytes),
      threshold,
      totalShares,
      version: 1,
    };
    shares.push(
      trusteeIds ? { ...base, trusteeId: trusteeIds[s].trim() } : base
    );
  }

  return {
    commitmentSha256,
    escrowId,
    shares,
    threshold,
    totalShares,
  };
}

export async function createEscrowKeyBundle(options: {
  escrowId: string;
  secret?: Uint8Array;
  threshold: number;
  totalShares: number;
  trusteeIds?: readonly string[];
}): Promise<EscrowKeyBundle> {
  const seed = options.secret
    ? new Uint8Array(options.secret)
    : randomBytes(32);
  if (seed.byteLength !== 32) {
    throw new Error('Escrow X25519 seed must be exactly 32 bytes');
  }
  const [escrowPublicKey, split] = await Promise.all([
    deriveX25519PublicKeyFromSeed(seed),
    splitEscrowSecret({
      escrowId: options.escrowId,
      secret: seed,
      threshold: options.threshold,
      totalShares: options.totalShares,
      trusteeIds: options.trusteeIds,
    }),
  ]);
  seed.fill(0);
  return {
    ...split,
    escrowPublicKey,
  };
}

export async function combineEscrowShares(
  shares: readonly EscrowShare[],
  options?: Readonly<{ expectedCommitmentSha256?: string }>
): Promise<CombineEscrowSharesResult> {
  if (!Array.isArray(shares) || shares.length === 0) {
    return { ok: false, reason: 'insufficient-shares' };
  }
  const [first] = shares;
  if (
    !first ||
    first.version !== 1 ||
    !first.escrowId ||
    !Number.isInteger(first.threshold) ||
    !Number.isInteger(first.totalShares) ||
    first.threshold < 2 ||
    first.threshold > first.totalShares ||
    first.totalShares > 255 ||
    !/^[0-9a-f]{64}$/.test(first.commitmentSha256)
  ) {
    return { ok: false, reason: 'invalid-share' };
  }
  if (
    options?.expectedCommitmentSha256 &&
    !timingSafeEqualStrings(
      first.commitmentSha256,
      options.expectedCommitmentSha256
    )
  ) {
    return { ok: false, reason: 'commitment-mismatch' };
  }

  const seenIndices = new Set<number>();
  const decoded: Array<{ bytes: Uint8Array; index: number }> = [];
  const badShareIndexes: number[] = [];

  for (const share of shares) {
    if (
      !share ||
      share.version !== 1 ||
      share.escrowId !== first.escrowId ||
      share.threshold !== first.threshold ||
      share.totalShares !== first.totalShares ||
      !timingSafeEqualStrings(share.commitmentSha256, first.commitmentSha256)
    ) {
      return { ok: false, reason: 'mismatched-metadata' };
    }
    if (
      !Number.isInteger(share.index) ||
      share.index < 1 ||
      share.index > first.totalShares
    ) {
      return { ok: false, reason: 'invalid-share' };
    }
    if (seenIndices.has(share.index)) {
      return { ok: false, reason: 'duplicate-index' };
    }
    seenIndices.add(share.index);
    const bytes = base64UrlToBytes(share.shareData);
    if (!bytes || bytes.byteLength !== 32) {
      return { ok: false, reason: 'invalid-share' };
    }
    const expectedShareCommit = await computeEscrowShareCommitment({
      escrowId: share.escrowId,
      index: share.index,
      shareBytes: bytes,
      threshold: share.threshold,
      totalShares: share.totalShares,
    });
    if (
      !/^[0-9a-f]{64}$/.test(share.shareCommitmentSha256) ||
      !timingSafeEqualStrings(expectedShareCommit, share.shareCommitmentSha256)
    ) {
      badShareIndexes.push(share.index);
    }
    decoded.push({ bytes, index: share.index });
  }

  if (badShareIndexes.length > 0) {
    return { badShareIndexes, ok: false, reason: 'commitment-mismatch' };
  }
  if (decoded.length < first.threshold) {
    return { ok: false, reason: 'insufficient-shares' };
  }

  const baseSlice = decoded.slice(0, first.threshold);
  const baseXs = baseSlice.map((entry) => entry.index);
  const secret = new Uint8Array(32);

  for (let byteIdx = 0; byteIdx < 32; byteIdx++) {
    const baseYs = baseSlice.map((entry) => entry.bytes[byteIdx]);
    secret[byteIdx] = shamirLagrangeAtX(baseXs, baseYs, 0);
    // Verify every oversupplied share lies on the exact same polynomial
    for (let extra = first.threshold; extra < decoded.length; extra++) {
      const candidate = decoded[extra];
      const expectedY = shamirLagrangeAtX(baseXs, baseYs, candidate.index);
      if (
        candidate.bytes[byteIdx] !== expectedY &&
        !badShareIndexes.includes(candidate.index)
      ) {
        badShareIndexes.push(candidate.index);
      }
    }
  }

  if (badShareIndexes.length > 0) {
    secret.fill(0);
    return { badShareIndexes, ok: false, reason: 'commitment-mismatch' };
  }

  const actualCommitment = await computeEscrowRootCommitment({
    escrowId: first.escrowId,
    secret,
    threshold: first.threshold,
    totalShares: first.totalShares,
  });
  if (!timingSafeEqualStrings(actualCommitment, first.commitmentSha256)) {
    secret.fill(0);
    return { ok: false, reason: 'commitment-mismatch' };
  }

  return {
    commitmentSha256: first.commitmentSha256,
    escrowId: first.escrowId,
    ok: true,
    secret,
  };
}

function encodeEscrowWrapAad(fields: {
  commitmentSha256: string;
  escrowId: string;
  index: number;
  recipientPublicKey: string;
  shareCommitmentSha256: string;
  spaceId: string;
  threshold: number;
  totalShares: number;
  trusteeId: string;
}): Uint8Array {
  return encodeInjectiveFields([
    'e2ee-escrow-wrap-v1',
    fields.spaceId,
    fields.escrowId,
    String(fields.index),
    String(fields.threshold),
    String(fields.totalShares),
    fields.trusteeId,
    fields.recipientPublicKey,
    fields.commitmentSha256,
    fields.shareCommitmentSha256,
  ]);
}

export async function wrapEscrowShareForRecipient(options: {
  recipientPublicKey: string;
  share: EscrowShare;
  spaceId: string;
  trusteeId: string;
}): Promise<WrappedEscrowShare> {
  const shareBytes = base64UrlToBytes(options.share.shareData);
  if (!shareBytes || shareBytes.byteLength !== 32) {
    throw new Error('Invalid shareData length');
  }
  const recipientKey = await importX25519PublicKey(options.recipientPublicKey);
  if (!recipientKey) {
    throw new Error('Invalid recipient X25519 public key');
  }
  const eph = await generateEphemeralPairingKeyPair();
  const shared = await deriveEphemeralSharedSecret(
    eph.privateKey,
    options.recipientPublicKey
  );
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const aad = encodeEscrowWrapAad({
    commitmentSha256: options.share.commitmentSha256,
    escrowId: options.share.escrowId,
    index: options.share.index,
    recipientPublicKey: options.recipientPublicKey,
    shareCommitmentSha256: options.share.shareCommitmentSha256,
    spaceId: options.spaceId,
    threshold: options.share.threshold,
    totalShares: options.share.totalShares,
    trusteeId: options.trusteeId,
  });
  const aesKey = await hkdfDeriveAesGcmKey(shared, salt, aad);
  shared.fill(0);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      {
        additionalData: toArrayBuffer(aad),
        iv: toArrayBuffer(iv),
        name: 'AES-GCM',
      },
      aesKey,
      toArrayBuffer(shareBytes)
    )
  );
  return {
    commitmentSha256: options.share.commitmentSha256,
    ephemeralPublicKey: eph.publicKey,
    escrowId: options.share.escrowId,
    index: options.share.index,
    iv: bytesToBase64Url(iv),
    recipientPublicKey: options.recipientPublicKey,
    salt: bytesToBase64Url(salt),
    shareCommitmentSha256: options.share.shareCommitmentSha256,
    spaceId: options.spaceId,
    threshold: options.share.threshold,
    totalShares: options.share.totalShares,
    trusteeId: options.trusteeId,
    version: 1,
    wrappedShare: bytesToBase64Url(ct),
  };
}

export async function unwrapEscrowShare(
  wrapped: WrappedEscrowShare,
  recipientPrivateKey: CryptoKey
): Promise<
  | Readonly<{ ok: true; share: EscrowShare }>
  | Readonly<{
      ok: false;
      reason: 'commitment-mismatch' | 'decryption-failed' | 'invalid-format';
    }>
> {
  if (
    !wrapped ||
    wrapped.version !== 1 ||
    !wrapped.spaceId ||
    !wrapped.escrowId ||
    !wrapped.trusteeId ||
    !Number.isInteger(wrapped.index) ||
    wrapped.index < 1 ||
    wrapped.index > 255
  ) {
    return { ok: false, reason: 'invalid-format' };
  }
  const salt = base64UrlToBytes(wrapped.salt);
  const iv = base64UrlToBytes(wrapped.iv);
  const ct = base64UrlToBytes(wrapped.wrappedShare);
  if (
    !salt ||
    salt.byteLength !== 16 ||
    !iv ||
    iv.byteLength !== 12 ||
    !ct ||
    ct.byteLength < 48
  ) {
    return { ok: false, reason: 'invalid-format' };
  }
  let shared: Uint8Array;
  try {
    shared = await deriveEphemeralSharedSecret(
      recipientPrivateKey,
      wrapped.ephemeralPublicKey
    );
  } catch {
    return { ok: false, reason: 'decryption-failed' };
  }
  const aad = encodeEscrowWrapAad(wrapped);
  try {
    const aesKey = await hkdfDeriveAesGcmKey(shared, salt, aad);
    const plain = new Uint8Array(
      await crypto.subtle.decrypt(
        {
          additionalData: toArrayBuffer(aad),
          iv: toArrayBuffer(iv),
          name: 'AES-GCM',
        },
        aesKey,
        toArrayBuffer(ct)
      )
    );
    if (plain.byteLength !== 32) {
      return { ok: false, reason: 'decryption-failed' };
    }
    const expectedShareCommit = await computeEscrowShareCommitment({
      escrowId: wrapped.escrowId,
      index: wrapped.index,
      shareBytes: plain,
      threshold: wrapped.threshold,
      totalShares: wrapped.totalShares,
    });
    if (
      !timingSafeEqualStrings(
        expectedShareCommit,
        wrapped.shareCommitmentSha256
      )
    ) {
      plain.fill(0);
      return { ok: false, reason: 'commitment-mismatch' };
    }
    return {
      ok: true,
      share: {
        commitmentSha256: wrapped.commitmentSha256,
        escrowId: wrapped.escrowId,
        index: wrapped.index,
        shareCommitmentSha256: wrapped.shareCommitmentSha256,
        shareData: bytesToBase64Url(plain),
        threshold: wrapped.threshold,
        totalShares: wrapped.totalShares,
        trusteeId: wrapped.trusteeId,
        version: 1,
      },
    };
  } catch {
    return { ok: false, reason: 'decryption-failed' };
  } finally {
    shared.fill(0);
  }
}

export async function rewrapEscrowShareForRequester(options: {
  requesterRecoveryPublicKey: string;
  trusteePrivateKey: CryptoKey;
  wrapped: WrappedEscrowShare;
}): Promise<
  | Readonly<{ ok: true; rewrapped: WrappedEscrowShare }>
  | Readonly<{
      ok: false;
      reason: 'commitment-mismatch' | 'decryption-failed' | 'invalid-format';
    }>
> {
  const unwrapped = await unwrapEscrowShare(
    options.wrapped,
    options.trusteePrivateKey
  );
  if (!unwrapped.ok) return unwrapped;
  const rewrapped = await wrapEscrowShareForRecipient({
    recipientPublicKey: options.requesterRecoveryPublicKey,
    share: unwrapped.share,
    spaceId: options.wrapped.spaceId,
    trusteeId: options.wrapped.trusteeId,
  });
  return { ok: true, rewrapped };
}

// 6. Public-Key-Wrapped, Signed, DEK-Committed .platevault.enc v1 Archive

export interface VaultArchiveDocumentEntry {
  readonly docId: string;
  readonly epochRecordsJson?: string;
  readonly markdown: string;
  readonly oplogBase64?: string;
  readonly title: string;
  readonly updatedAt: number;
  readonly valueJson: string;
}

export interface VaultArchivePayload {
  readonly docs: readonly VaultArchiveDocumentEntry[];
  readonly exportedAt: number;
  readonly headEpochIds: Readonly<
    Record<string, Readonly<{ epochId: string; seq: number }>>
  >;
  readonly linkedDocIds: readonly string[];
  readonly roomMetadata?: Readonly<Record<string, string>>;
  readonly spaceId: string;
  readonly version: 1;
}

export type VaultArchiveKeyWrap =
  | Readonly<{
      ephemeralPublicKey: string;
      iterations: number;
      iv: string;
      kdfSalt: string;
      kind: 'recovery-phrase';
      recipientPublicKey: string;
      salt: string;
      wrappedDek: string;
    }>
  | Readonly<{
      commitmentSha256: string;
      ephemeralPublicKey: string;
      escrowId: string;
      iv: string;
      kind: 'org-escrow';
      recipientPublicKey: string;
      salt: string;
      threshold: number;
      totalShares: number;
      wrappedDek: string;
    }>;

export interface PlateVaultArchive {
  readonly aadSha256: string;
  readonly archiveId: string;
  readonly archiveSha256: string;
  readonly backupSeq: number;
  readonly cipher: typeof VAULT_ARCHIVE_CIPHER;
  readonly ciphertext: string;
  readonly createdAt: number;
  readonly dekCommitmentSha256: string;
  readonly headEpochDigestSha256: string;
  readonly iv: string;
  readonly keyWraps: readonly [VaultArchiveKeyWrap, ...VaultArchiveKeyWrap[]];
  readonly magic: typeof VAULT_ARCHIVE_MAGIC;
  readonly salt: string;
  readonly sig?: string;
  readonly signerDeviceId?: string;
  readonly spaceId: string;
  readonly version: 1;
}

export type VaultSealRecipients =
  | Readonly<{
      escrow?: Readonly<{
        commitmentSha256: string;
        escrowId: string;
        publicKey: string;
        threshold: number;
        totalShares: number;
      }>;
      recovery: Readonly<{
        iterations: number;
        kdfSalt: string;
        publicKey: string;
      }>;
    }>
  | Readonly<{
      escrow: Readonly<{
        commitmentSha256: string;
        escrowId: string;
        publicKey: string;
        threshold: number;
        totalShares: number;
      }>;
      recovery?: Readonly<{
        iterations: number;
        kdfSalt: string;
        publicKey: string;
      }>;
    }>;

async function computeHeadEpochDigest(
  headEpochIds: Readonly<
    Record<string, Readonly<{ epochId: string; seq: number }>>
  >
): Promise<string> {
  const entries = Object.keys(headEpochIds)
    .sort()
    .flatMap((docId) => {
      const head = headEpochIds[docId];
      return [docId, head.epochId, String(head.seq)];
    });
  return sha256Hex(
    encodeInjectiveFields(['platevault-head-epochs-v1', ...entries])
  );
}

async function computeDekCommitment(dek: Uint8Array): Promise<string> {
  return sha256Hex(encodeInjectiveFields(['platevault-dek-commit-v1', dek]));
}

function encodeDekWrapAad(options: {
  archiveId: string;
  backupSeq: number;
  dekCommitmentSha256: string;
  spaceId: string;
  wrapMeta:
    | Readonly<{
        iterations: number;
        kdfSalt: string;
        kind: 'recovery-phrase';
        recipientPublicKey: string;
        salt: string;
      }>
    | Readonly<{
        commitmentSha256: string;
        escrowId: string;
        kind: 'org-escrow';
        recipientPublicKey: string;
        salt: string;
        threshold: number;
        totalShares: number;
      }>;
}): Uint8Array {
  const base = [
    'platevault-wrap-v1',
    VAULT_ARCHIVE_MAGIC,
    '1',
    options.archiveId,
    options.spaceId,
    String(options.backupSeq),
    options.dekCommitmentSha256,
    options.wrapMeta.kind,
    options.wrapMeta.recipientPublicKey,
    options.wrapMeta.salt,
  ];
  if (options.wrapMeta.kind === 'recovery-phrase') {
    base.push(options.wrapMeta.kdfSalt, String(options.wrapMeta.iterations));
  } else {
    base.push(
      options.wrapMeta.escrowId,
      String(options.wrapMeta.threshold),
      String(options.wrapMeta.totalShares),
      options.wrapMeta.commitmentSha256
    );
  }
  return encodeInjectiveFields(base);
}

function encodeArchivePayloadAad(header: {
  archiveId: string;
  backupSeq: number;
  cipher: typeof VAULT_ARCHIVE_CIPHER;
  createdAt: number;
  dekCommitmentSha256: string;
  headEpochDigestSha256: string;
  iv: string;
  keyWraps: readonly VaultArchiveKeyWrap[];
  magic: typeof VAULT_ARCHIVE_MAGIC;
  salt: string;
  spaceId: string;
  version: 1;
}): Uint8Array {
  return encodeInjectiveFields([
    'platevault-payload-v1',
    header.magic,
    String(header.version),
    header.archiveId,
    header.spaceId,
    String(header.backupSeq),
    String(header.createdAt),
    header.cipher,
    header.salt,
    header.iv,
    header.dekCommitmentSha256,
    header.headEpochDigestSha256,
    canonicalJson(header.keyWraps),
  ]);
}

async function computeArchiveDigest(
  aadSha256: string,
  ciphertext: string
): Promise<string> {
  return sha256Hex(
    encodeInjectiveFields(['platevault-archive-v1', aadSha256, ciphertext])
  );
}

function encodeArchiveSignatureInput(
  archiveSha256: string,
  signerDeviceId: string
): Uint8Array {
  return encodeInjectiveFields([
    'platevault-archive-sig-v1',
    archiveSha256,
    signerDeviceId,
  ]);
}

async function wrapDekAsymmetric(options: {
  aad: Uint8Array;
  dek: Uint8Array;
  recipientPublicKey: string;
  salt: Uint8Array;
}): Promise<
  Readonly<{ ephemeralPublicKey: string; iv: string; wrappedDek: string }>
> {
  const eph = await generateEphemeralPairingKeyPair();
  const shared = await deriveEphemeralSharedSecret(
    eph.privateKey,
    options.recipientPublicKey
  );
  const iv = randomBytes(12);
  try {
    const kek = await hkdfDeriveAesGcmKey(shared, options.salt, options.aad);
    const wrapped = new Uint8Array(
      await crypto.subtle.encrypt(
        {
          additionalData: toArrayBuffer(options.aad),
          iv: toArrayBuffer(iv),
          name: 'AES-GCM',
        },
        kek,
        toArrayBuffer(options.dek)
      )
    );
    return {
      ephemeralPublicKey: eph.publicKey,
      iv: bytesToBase64Url(iv),
      wrappedDek: bytesToBase64Url(wrapped),
    };
  } finally {
    shared.fill(0);
  }
}

async function unwrapDekAsymmetric(options: {
  aad: Uint8Array;
  ephemeralPublicKey: string;
  iv: string;
  recipientPrivateKey: CryptoKey;
  salt: string;
  wrappedDek: string;
}): Promise<Uint8Array | null> {
  const saltBytes = base64UrlToBytes(options.salt);
  const ivBytes = base64UrlToBytes(options.iv);
  const ctBytes = base64UrlToBytes(options.wrappedDek);
  if (
    !saltBytes ||
    saltBytes.byteLength !== 16 ||
    !ivBytes ||
    ivBytes.byteLength !== 12 ||
    !ctBytes ||
    ctBytes.byteLength < 48
  ) {
    return null;
  }
  let shared: Uint8Array;
  try {
    shared = await deriveEphemeralSharedSecret(
      options.recipientPrivateKey,
      options.ephemeralPublicKey
    );
  } catch {
    return null;
  }
  try {
    const kek = await hkdfDeriveAesGcmKey(shared, saltBytes, options.aad);
    const plain = new Uint8Array(
      await crypto.subtle.decrypt(
        {
          additionalData: toArrayBuffer(options.aad),
          iv: toArrayBuffer(ivBytes),
          name: 'AES-GCM',
        },
        kek,
        toArrayBuffer(ctBytes)
      )
    );
    return plain.byteLength === 32 ? plain : null;
  } catch {
    return null;
  } finally {
    shared.fill(0);
  }
}

export async function sealVaultArchive(
  options: VaultSealRecipients &
    Readonly<{
      archiveId?: string;
      backupSeq: number;
      createdAt?: number;
      payload: VaultArchivePayload;
      signer?: Readonly<{ deviceId: string; signingPrivateKey: CryptoKey }>;
    }>
): Promise<PlateVaultArchive> {
  if (!options.recovery && !options.escrow) {
    throw new Error(
      'At least one recipient wrap (recovery or escrow) is required'
    );
  }
  if (!Number.isSafeInteger(options.backupSeq) || options.backupSeq < 0) {
    throw new Error('backupSeq must be a non-negative safe integer');
  }
  if (!options.payload.spaceId) {
    throw new Error('payload.spaceId is required');
  }
  const archiveId = options.archiveId ?? `pv_${bytesToHex(randomBytes(12))}`;
  const createdAt = options.createdAt ?? Date.now();
  const dek = randomBytes(32);
  const salt = randomBytes(16);
  const iv = randomBytes(12);

  try {
    const dekCommitmentSha256 = await computeDekCommitment(dek);
    const headEpochDigestSha256 = await computeHeadEpochDigest(
      options.payload.headEpochIds
    );
    const wraps: VaultArchiveKeyWrap[] = [];

    if (options.recovery) {
      const { iterations, kdfSalt, publicKey } = options.recovery;
      if (
        !Number.isInteger(iterations) ||
        iterations < MIN_PBKDF2_ITERATIONS ||
        iterations > MAX_PBKDF2_ITERATIONS
      ) {
        throw new Error('Invalid recovery PBKDF2 iterations');
      }
      if ((base64UrlToBytes(kdfSalt)?.byteLength ?? 0) !== 16) {
        throw new Error('Invalid recovery kdfSalt');
      }
      const wrapSalt = randomBytes(16);
      const wrapSaltB64 = bytesToBase64Url(wrapSalt);
      const wrapAad = encodeDekWrapAad({
        archiveId,
        backupSeq: options.backupSeq,
        dekCommitmentSha256,
        spaceId: options.payload.spaceId,
        wrapMeta: {
          iterations,
          kdfSalt,
          kind: 'recovery-phrase',
          recipientPublicKey: publicKey,
          salt: wrapSaltB64,
        },
      });
      const wrapped = await wrapDekAsymmetric({
        aad: wrapAad,
        dek,
        recipientPublicKey: publicKey,
        salt: wrapSalt,
      });
      wraps.push({
        ephemeralPublicKey: wrapped.ephemeralPublicKey,
        iterations,
        iv: wrapped.iv,
        kdfSalt,
        kind: 'recovery-phrase',
        recipientPublicKey: publicKey,
        salt: wrapSaltB64,
        wrappedDek: wrapped.wrappedDek,
      });
    }

    if (options.escrow) {
      const { commitmentSha256, escrowId, publicKey, threshold, totalShares } =
        options.escrow;
      if (
        !escrowId ||
        !/^[0-9a-f]{64}$/.test(commitmentSha256) ||
        !Number.isInteger(threshold) ||
        !Number.isInteger(totalShares) ||
        threshold < 2 ||
        threshold > totalShares ||
        totalShares > 255
      ) {
        throw new Error('Invalid escrow recipient parameters');
      }
      const wrapSalt = randomBytes(16);
      const wrapSaltB64 = bytesToBase64Url(wrapSalt);
      const wrapAad = encodeDekWrapAad({
        archiveId,
        backupSeq: options.backupSeq,
        dekCommitmentSha256,
        spaceId: options.payload.spaceId,
        wrapMeta: {
          commitmentSha256,
          escrowId,
          kind: 'org-escrow',
          recipientPublicKey: publicKey,
          salt: wrapSaltB64,
          threshold,
          totalShares,
        },
      });
      const wrapped = await wrapDekAsymmetric({
        aad: wrapAad,
        dek,
        recipientPublicKey: publicKey,
        salt: wrapSalt,
      });
      wraps.push({
        commitmentSha256,
        ephemeralPublicKey: wrapped.ephemeralPublicKey,
        escrowId,
        iv: wrapped.iv,
        kind: 'org-escrow',
        recipientPublicKey: publicKey,
        salt: wrapSaltB64,
        threshold,
        totalShares,
        wrappedDek: wrapped.wrappedDek,
      });
    }

    const keyWraps = wraps as [VaultArchiveKeyWrap, ...VaultArchiveKeyWrap[]];
    const saltB64 = bytesToBase64Url(salt);
    const ivB64 = bytesToBase64Url(iv);
    const aadBytes = encodeArchivePayloadAad({
      archiveId,
      backupSeq: options.backupSeq,
      cipher: VAULT_ARCHIVE_CIPHER,
      createdAt,
      dekCommitmentSha256,
      headEpochDigestSha256,
      iv: ivB64,
      keyWraps,
      magic: VAULT_ARCHIVE_MAGIC,
      salt: saltB64,
      spaceId: options.payload.spaceId,
      version: 1,
    });
    const aadSha256 = await sha256Hex(aadBytes);
    const payloadKey = await hkdfDeriveAesGcmKey(
      dek,
      salt,
      TEXT_ENCODER.encode('platevault-payload-key-v1')
    );
    const plaintext = TEXT_ENCODER.encode(JSON.stringify(options.payload));
    const ctBytes = new Uint8Array(
      await crypto.subtle.encrypt(
        {
          additionalData: toArrayBuffer(aadBytes),
          iv: toArrayBuffer(iv),
          name: 'AES-GCM',
        },
        payloadKey,
        toArrayBuffer(plaintext)
      )
    );
    const ciphertext = bytesToBase64Url(ctBytes);
    const archiveSha256 = await computeArchiveDigest(aadSha256, ciphertext);

    let archive: PlateVaultArchive = {
      aadSha256,
      archiveId,
      archiveSha256,
      backupSeq: options.backupSeq,
      cipher: VAULT_ARCHIVE_CIPHER,
      ciphertext,
      createdAt,
      dekCommitmentSha256,
      headEpochDigestSha256,
      iv: ivB64,
      keyWraps,
      magic: VAULT_ARCHIVE_MAGIC,
      salt: saltB64,
      spaceId: options.payload.spaceId,
      version: 1,
    };

    if (options.signer) {
      const sig = await signEd25519(
        options.signer.signingPrivateKey,
        encodeArchiveSignatureInput(archiveSha256, options.signer.deviceId)
      );
      archive = {
        ...archive,
        sig,
        signerDeviceId: options.signer.deviceId,
      };
    }

    const totalSize = TEXT_ENCODER.encode(JSON.stringify(archive)).byteLength;
    if (totalSize > HARD_MAX_ARCHIVE_BYTES) {
      throw new Error(
        `Sealed archive (${totalSize} bytes) exceeds maximum (${HARD_MAX_ARCHIVE_BYTES} bytes)`
      );
    }

    return archive;
  } finally {
    dek.fill(0);
  }
}

export async function verifyVaultArchiveSignature(
  archive: PlateVaultArchive,
  signerSigningPublicKey: string
): Promise<boolean> {
  if (!archive.sig || !archive.signerDeviceId) return false;
  const aadBytes = encodeArchivePayloadAad(archive);
  const expectedAad = await sha256Hex(aadBytes);
  if (!timingSafeEqualStrings(expectedAad, archive.aadSha256)) return false;
  const expectedDigest = await computeArchiveDigest(
    expectedAad,
    archive.ciphertext
  );
  if (!timingSafeEqualStrings(expectedDigest, archive.archiveSha256)) {
    return false;
  }
  return verifyEd25519(
    signerSigningPublicKey,
    encodeArchiveSignatureInput(expectedDigest, archive.signerDeviceId),
    archive.sig
  );
}

const ARCHIVE_ALLOWED_KEYS = new Set([
  'aadSha256',
  'archiveId',
  'archiveSha256',
  'backupSeq',
  'cipher',
  'ciphertext',
  'createdAt',
  'dekCommitmentSha256',
  'headEpochDigestSha256',
  'iv',
  'keyWraps',
  'magic',
  'salt',
  'sig',
  'signerDeviceId',
  'spaceId',
  'version',
]);

const RECOVERY_WRAP_ALLOWED_KEYS = new Set([
  'ephemeralPublicKey',
  'iterations',
  'iv',
  'kdfSalt',
  'kind',
  'recipientPublicKey',
  'salt',
  'wrappedDek',
]);

const ESCROW_WRAP_ALLOWED_KEYS = new Set([
  'commitmentSha256',
  'ephemeralPublicKey',
  'escrowId',
  'iv',
  'kind',
  'recipientPublicKey',
  'salt',
  'threshold',
  'totalShares',
  'wrappedDek',
]);

function looksLikePlaintextJsonBytes(bytes: Uint8Array): boolean {
  let i = 0;
  while (
    i < bytes.length &&
    (bytes[i] === 0x20 ||
      bytes[i] === 0x09 ||
      bytes[i] === 0x0a ||
      bytes[i] === 0x0d)
  ) {
    i += 1;
  }
  if (i >= bytes.length) return false;
  const first = bytes[i];
  if (first !== 0x7b && first !== 0x5b && first !== 0x22) return false;
  try {
    const text = TEXT_DECODER.decode(bytes);
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

export async function openVaultArchive(
  archive: PlateVaultArchive,
  credentials:
    | Readonly<{
        expectedSpaceId?: string;
        kind: 'recovery-phrase';
        phrase: string;
      }>
    | Readonly<{
        expectedCommitmentSha256?: string;
        expectedSpaceId?: string;
        kind: 'org-escrow';
        shares: readonly EscrowShare[];
      }>
    | Readonly<{
        escrowId: string;
        expectedSpaceId?: string;
        kind: 'org-escrow-secret';
        secret: Uint8Array;
      }>
): Promise<
  | Readonly<{ freshness: 'unknown'; ok: true; payload: VaultArchivePayload }>
  | Readonly<{
      ok: false;
      reason:
        | 'decryption-failed'
        | 'dek-commitment-mismatch'
        | 'integrity-mismatch'
        | 'invalid-credentials'
        | 'invalid-format'
        | 'space-mismatch'
        | 'wrap-not-found';
    }>
> {
  const inspection = await inspectVaultArchiveOpacity(archive, {
    maxPbkdf2Iterations: MAX_PBKDF2_ITERATIONS,
    minPbkdf2Iterations: MIN_PBKDF2_ITERATIONS,
  });
  if (!inspection.ok) {
    const isIntegrity = inspection.reasons.some(
      (r) => r.includes('aadSha256') || r.includes('archiveSha256')
    );
    return {
      ok: false,
      reason: isIntegrity ? 'integrity-mismatch' : 'invalid-format',
    };
  }
  if (
    credentials.expectedSpaceId &&
    archive.spaceId !== credentials.expectedSpaceId
  ) {
    return { ok: false, reason: 'space-mismatch' };
  }

  let dek: Uint8Array | null = null;
  if (credentials.kind === 'recovery-phrase') {
    const wrap = archive.keyWraps.find(
      (
        entry
      ): entry is Extract<VaultArchiveKeyWrap, { kind: 'recovery-phrase' }> =>
        entry.kind === 'recovery-phrase'
    );
    if (!wrap) return { ok: false, reason: 'wrap-not-found' };
    const kdfSalt = base64UrlToBytes(wrap.kdfSalt);
    if (!kdfSalt || kdfSalt.byteLength !== 16) {
      return { ok: false, reason: 'invalid-format' };
    }
    let kp: RecoveryWrappingKeyPair;
    try {
      kp = await deriveRecoveryWrappingKeyPair(credentials.phrase, {
        iterations: wrap.iterations,
        salt: kdfSalt,
      });
    } catch {
      return { ok: false, reason: 'invalid-credentials' };
    }
    const wrapAad = encodeDekWrapAad({
      archiveId: archive.archiveId,
      backupSeq: archive.backupSeq,
      dekCommitmentSha256: archive.dekCommitmentSha256,
      spaceId: archive.spaceId,
      wrapMeta: {
        iterations: wrap.iterations,
        kdfSalt: wrap.kdfSalt,
        kind: 'recovery-phrase',
        recipientPublicKey: wrap.recipientPublicKey,
        salt: wrap.salt,
      },
    });
    dek = await unwrapDekAsymmetric({
      aad: wrapAad,
      ephemeralPublicKey: wrap.ephemeralPublicKey,
      iv: wrap.iv,
      recipientPrivateKey: kp.privateKey,
      salt: wrap.salt,
      wrappedDek: wrap.wrappedDek,
    });
  } else if (credentials.kind === 'org-escrow') {
    const wrap = archive.keyWraps.find(
      (entry): entry is Extract<VaultArchiveKeyWrap, { kind: 'org-escrow' }> =>
        entry.kind === 'org-escrow'
    );
    if (!wrap) return { ok: false, reason: 'wrap-not-found' };
    if (
      credentials.expectedCommitmentSha256 &&
      !timingSafeEqualStrings(
        wrap.commitmentSha256,
        credentials.expectedCommitmentSha256
      )
    ) {
      return { ok: false, reason: 'invalid-credentials' };
    }
    const combined = await combineEscrowShares(credentials.shares, {
      expectedCommitmentSha256: wrap.commitmentSha256,
    });
    if (!combined.ok || combined.escrowId !== wrap.escrowId) {
      return { ok: false, reason: 'invalid-credentials' };
    }
    const escrowPriv = await importX25519PrivateKeyFromSeed(
      combined.secret,
      false
    );
    combined.secret.fill(0);
    const wrapAad = encodeDekWrapAad({
      archiveId: archive.archiveId,
      backupSeq: archive.backupSeq,
      dekCommitmentSha256: archive.dekCommitmentSha256,
      spaceId: archive.spaceId,
      wrapMeta: {
        commitmentSha256: wrap.commitmentSha256,
        escrowId: wrap.escrowId,
        kind: 'org-escrow',
        recipientPublicKey: wrap.recipientPublicKey,
        salt: wrap.salt,
        threshold: wrap.threshold,
        totalShares: wrap.totalShares,
      },
    });
    dek = await unwrapDekAsymmetric({
      aad: wrapAad,
      ephemeralPublicKey: wrap.ephemeralPublicKey,
      iv: wrap.iv,
      recipientPrivateKey: escrowPriv,
      salt: wrap.salt,
      wrappedDek: wrap.wrappedDek,
    });
  } else {
    const wrap = archive.keyWraps.find(
      (entry): entry is Extract<VaultArchiveKeyWrap, { kind: 'org-escrow' }> =>
        entry.kind === 'org-escrow' && entry.escrowId === credentials.escrowId
    );
    if (!wrap) return { ok: false, reason: 'wrap-not-found' };
    if (credentials.secret.byteLength !== 32) {
      return { ok: false, reason: 'invalid-credentials' };
    }
    const escrowPriv = await importX25519PrivateKeyFromSeed(
      credentials.secret,
      false
    );
    const wrapAad = encodeDekWrapAad({
      archiveId: archive.archiveId,
      backupSeq: archive.backupSeq,
      dekCommitmentSha256: archive.dekCommitmentSha256,
      spaceId: archive.spaceId,
      wrapMeta: {
        commitmentSha256: wrap.commitmentSha256,
        escrowId: wrap.escrowId,
        kind: 'org-escrow',
        recipientPublicKey: wrap.recipientPublicKey,
        salt: wrap.salt,
        threshold: wrap.threshold,
        totalShares: wrap.totalShares,
      },
    });
    dek = await unwrapDekAsymmetric({
      aad: wrapAad,
      ephemeralPublicKey: wrap.ephemeralPublicKey,
      iv: wrap.iv,
      recipientPrivateKey: escrowPriv,
      salt: wrap.salt,
      wrappedDek: wrap.wrappedDek,
    });
  }

  if (!dek) {
    return { ok: false, reason: 'decryption-failed' };
  }

  try {
    const dekCommit = await computeDekCommitment(dek);
    if (!timingSafeEqualStrings(dekCommit, archive.dekCommitmentSha256)) {
      return { ok: false, reason: 'dek-commitment-mismatch' };
    }
    const saltBytes = base64UrlToBytes(archive.salt);
    const ivBytes = base64UrlToBytes(archive.iv);
    const ctBytes = base64UrlToBytes(archive.ciphertext);
    if (!saltBytes || !ivBytes || !ctBytes) {
      return { ok: false, reason: 'invalid-format' };
    }
    const aadBytes = encodeArchivePayloadAad(archive);
    const payloadKey = await hkdfDeriveAesGcmKey(
      dek,
      saltBytes,
      TEXT_ENCODER.encode('platevault-payload-key-v1')
    );
    const plainBytes = new Uint8Array(
      await crypto.subtle.decrypt(
        {
          additionalData: toArrayBuffer(aadBytes),
          iv: toArrayBuffer(ivBytes),
          name: 'AES-GCM',
        },
        payloadKey,
        toArrayBuffer(ctBytes)
      )
    );
    const parsed = JSON.parse(
      TEXT_DECODER.decode(plainBytes)
    ) as VaultArchivePayload;
    if (
      !parsed ||
      parsed.version !== 1 ||
      parsed.spaceId !== archive.spaceId ||
      !Array.isArray(parsed.docs)
    ) {
      return { ok: false, reason: 'space-mismatch' };
    }
    const computedHeads = await computeHeadEpochDigest(parsed.headEpochIds);
    if (!timingSafeEqualStrings(computedHeads, archive.headEpochDigestSha256)) {
      return { ok: false, reason: 'integrity-mismatch' };
    }
    return { freshness: 'unknown', ok: true, payload: parsed };
  } catch {
    return { ok: false, reason: 'decryption-failed' };
  } finally {
    dek.fill(0);
  }
}

export async function inspectVaultArchiveOpacity(
  archive: unknown,
  options?: Readonly<{
    forbiddenSubstrings?: readonly string[];
    maxArchiveBytes?: number;
    maxPbkdf2Iterations?: number;
    minBackupSeq?: number;
    minPbkdf2Iterations?: number;
    requireSigned?: boolean;
  }>
): Promise<
  | Readonly<{ archive: PlateVaultArchive; byteLength: number; ok: true }>
  | Readonly<{ ok: false; reasons: readonly string[] }>
> {
  const reasons: string[] = [];
  if (!archive || typeof archive !== 'object' || Array.isArray(archive)) {
    return { ok: false, reasons: ['archive must be a plain object'] };
  }
  const rec = archive as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (!ARCHIVE_ALLOWED_KEYS.has(key)) {
      reasons.push(`unexpected archive field: ${key}`);
    }
  }
  const serialized = JSON.stringify(rec);
  const { byteLength } = TEXT_ENCODER.encode(serialized);
  const maxBytes = options?.maxArchiveBytes ?? HARD_MAX_ARCHIVE_BYTES;
  if (byteLength > maxBytes) {
    reasons.push(`archive size ${byteLength} exceeds max ${maxBytes}`);
  }
  if (rec.magic !== VAULT_ARCHIVE_MAGIC) reasons.push('invalid archive magic');
  if (rec.version !== 1) reasons.push('unsupported archive version');
  if (rec.cipher !== VAULT_ARCHIVE_CIPHER) {
    reasons.push('unsupported archive cipher');
  }
  if (typeof rec.archiveId !== 'string' || rec.archiveId.length === 0) {
    reasons.push('missing archiveId');
  }
  if (typeof rec.spaceId !== 'string' || rec.spaceId.length === 0) {
    reasons.push('missing spaceId');
  }
  if (
    typeof rec.backupSeq !== 'number' ||
    !Number.isSafeInteger(rec.backupSeq) ||
    rec.backupSeq < 0
  ) {
    reasons.push('invalid backupSeq');
  } else if (
    options?.minBackupSeq !== undefined &&
    rec.backupSeq < options.minBackupSeq
  ) {
    reasons.push(
      `backupSeq ${rec.backupSeq} regresses below minimum ${options.minBackupSeq}`
    );
  }
  if (typeof rec.createdAt !== 'number' || !Number.isFinite(rec.createdAt)) {
    reasons.push('invalid createdAt');
  }
  for (const hexField of [
    'aadSha256',
    'archiveSha256',
    'dekCommitmentSha256',
    'headEpochDigestSha256',
  ] as const) {
    const val = rec[hexField];
    if (typeof val !== 'string' || !/^[0-9a-f]{64}$/.test(val)) {
      reasons.push(`invalid ${hexField}`);
    }
  }
  const saltBytes =
    typeof rec.salt === 'string' ? base64UrlToBytes(rec.salt) : null;
  if (!saltBytes || saltBytes.byteLength !== 16) reasons.push('invalid salt');
  const ivBytes = typeof rec.iv === 'string' ? base64UrlToBytes(rec.iv) : null;
  if (!ivBytes || ivBytes.byteLength !== 12) reasons.push('invalid iv');
  const ctBytes =
    typeof rec.ciphertext === 'string'
      ? base64UrlToBytes(rec.ciphertext)
      : null;
  if (!ctBytes || ctBytes.byteLength < 28) {
    reasons.push('invalid ciphertext');
  } else if (looksLikePlaintextJsonBytes(ctBytes)) {
    reasons.push('ciphertext contains plaintext JSON');
  }

  if (
    options?.requireSigned &&
    (typeof rec.signerDeviceId !== 'string' ||
      rec.signerDeviceId.length === 0 ||
      typeof rec.sig !== 'string' ||
      (base64UrlToBytes(rec.sig)?.byteLength ?? 0) !== 64)
  ) {
    reasons.push('archive must carry a valid Ed25519 signerDeviceId and sig');
  }

  const minIter = options?.minPbkdf2Iterations ?? MIN_PBKDF2_ITERATIONS;
  const maxIter = options?.maxPbkdf2Iterations ?? MAX_PBKDF2_ITERATIONS;

  if (!Array.isArray(rec.keyWraps) || rec.keyWraps.length === 0) {
    reasons.push('keyWraps must be a non-empty array');
  } else {
    const seenKinds = new Set<string>();
    for (const rawWrap of rec.keyWraps) {
      if (!rawWrap || typeof rawWrap !== 'object' || Array.isArray(rawWrap)) {
        reasons.push('invalid keyWrap entry');
        continue;
      }
      const w = rawWrap as Record<string, unknown>;
      if (w.kind === 'recovery-phrase') {
        if (seenKinds.has('recovery-phrase')) {
          reasons.push('duplicate recovery-phrase keyWrap');
        }
        seenKinds.add('recovery-phrase');
        for (const k of Object.keys(w)) {
          if (!RECOVERY_WRAP_ALLOWED_KEYS.has(k)) {
            reasons.push(`unexpected recovery keyWrap field: ${k}`);
          }
        }
        if (
          typeof w.iterations !== 'number' ||
          !Number.isInteger(w.iterations) ||
          w.iterations < minIter ||
          w.iterations > maxIter
        ) {
          reasons.push(
            `recovery keyWrap iterations out of allowed range [${minIter}, ${maxIter}]`
          );
        }
        if (
          typeof w.kdfSalt !== 'string' ||
          (base64UrlToBytes(w.kdfSalt)?.byteLength ?? 0) !== 16
        ) {
          reasons.push('invalid recovery kdfSalt');
        }
      } else if (w.kind === 'org-escrow') {
        if (seenKinds.has('org-escrow')) {
          reasons.push('duplicate org-escrow keyWrap');
        }
        seenKinds.add('org-escrow');
        for (const k of Object.keys(w)) {
          if (!ESCROW_WRAP_ALLOWED_KEYS.has(k)) {
            reasons.push(`unexpected escrow keyWrap field: ${k}`);
          }
        }
        if (
          typeof w.escrowId !== 'string' ||
          w.escrowId.length === 0 ||
          typeof w.commitmentSha256 !== 'string' ||
          !/^[0-9a-f]{64}$/.test(w.commitmentSha256) ||
          typeof w.threshold !== 'number' ||
          typeof w.totalShares !== 'number' ||
          !Number.isInteger(w.threshold) ||
          !Number.isInteger(w.totalShares) ||
          w.threshold < 2 ||
          w.threshold > w.totalShares ||
          w.totalShares > 255
        ) {
          reasons.push('invalid org-escrow keyWrap metadata');
        }
      } else {
        reasons.push(`unsupported keyWrap kind: ${String(w.kind)}`);
        continue;
      }
      if (
        typeof w.ephemeralPublicKey !== 'string' ||
        (base64UrlToBytes(w.ephemeralPublicKey)?.byteLength ?? 0) !== 32 ||
        typeof w.recipientPublicKey !== 'string' ||
        (base64UrlToBytes(w.recipientPublicKey)?.byteLength ?? 0) !== 32 ||
        typeof w.salt !== 'string' ||
        (base64UrlToBytes(w.salt)?.byteLength ?? 0) !== 16 ||
        typeof w.iv !== 'string' ||
        (base64UrlToBytes(w.iv)?.byteLength ?? 0) !== 12 ||
        typeof w.wrappedDek !== 'string' ||
        (base64UrlToBytes(w.wrappedDek)?.byteLength ?? 0) < 48
      ) {
        reasons.push(`malformed crypto fields on ${String(w.kind)} keyWrap`);
      }
    }
  }

  if (reasons.length === 0) {
    const typed = rec as unknown as PlateVaultArchive;
    const expectedAad = await sha256Hex(encodeArchivePayloadAad(typed));
    if (!timingSafeEqualStrings(expectedAad, typed.aadSha256)) {
      reasons.push('aadSha256 mismatch');
    }
    const expectedArchive = await computeArchiveDigest(
      expectedAad,
      typed.ciphertext
    );
    if (!timingSafeEqualStrings(expectedArchive, typed.archiveSha256)) {
      reasons.push('archiveSha256 mismatch');
    }
  }

  // Deep forbidden-token scan (only tokens >= 8 bytes to prevent false positives in random ciphertext).
  // Scans decoded ciphertext in-place as raw bytes (zero large string allocations for 16 MiB archives).
  if (options?.forbiddenSubstrings && options.forbiddenSubstrings.length > 0) {
    const headerOnly = JSON.stringify({ ...rec, ciphertext: '' }).toLowerCase();
    for (const token of options.forbiddenSubstrings) {
      const tokenBytes = TEXT_ENCODER.encode(token);
      if (tokenBytes.byteLength < MIN_FORBIDDEN_TOKEN_BYTES) continue;
      const lower = token.toLowerCase();
      const lowerBytes = TEXT_ENCODER.encode(lower);
      const b64u = bytesToBase64Url(tokenBytes);
      const b64 = btoa(
        Array.from(tokenBytes, (b) => String.fromCharCode(b)).join('')
      ).replace(/=+$/g, '');
      const hex = bytesToHex(tokenBytes);
      const hexBytes = TEXT_ENCODER.encode(hex);
      if (
        serialized.includes(token) ||
        headerOnly.includes(lower) ||
        serialized.includes(b64u) ||
        serialized.includes(b64) ||
        headerOnly.includes(hex) ||
        (ctBytes !== null &&
          (containsBytes(ctBytes, tokenBytes) ||
            containsBytesAsciiCaseInsensitive(ctBytes, lowerBytes) ||
            containsBytesAsciiCaseInsensitive(ctBytes, hexBytes)))
      ) {
        reasons.push(`forbidden plaintext token detected in archive`);
        break;
      }
    }
  }

  if (reasons.length > 0) {
    return { ok: false, reasons };
  }
  return {
    archive: rec as unknown as PlateVaultArchive,
    byteLength,
    ok: true,
  };
}
