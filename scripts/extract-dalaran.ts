import path from 'node:path';
import { defaultDalaranTiles } from '../src/coords';
import { extractDalaran, parseTileWindow } from '../src/extract/pipeline';

const args = process.argv.slice(2);

const valueAfter = (flag: string): string | undefined => {
  const index = args.indexOf(flag);
  if (index === -1) {
    return undefined;
  }
  return args[index + 1];
};

const help = args.includes('-h') || args.includes('--help');
if (help) {
  console.log(`Extract Dalaran from a Wrath of the Lich King 3.3.5a client.

Usage:
  npm run extract -- --client /path/to/wow
  WOW_CLIENT_PATH=/path/to/wow npm run extract

Options:
  --client <dir>         Install directory that contains Data/ (or WOW_CLIENT_PATH)
  --out <dir>            Output directory (default public/data, or WOW_DATA_OUT)
  --locale <code>        Four-letter locale such as enUS (default: auto)
  --tiles <x,y>          ADT window MINX-MAXX,MINY-MAXY. Default is derived from the
                         public Dalaran teleport plus 1200 yards.
  --texture-size <px>    Maximum texture edge (default 512)
  -h, --help             Show this help

Game files stay in the output directory, which is gitignored.
`);
  process.exit(0);
}

const client = valueAfter('--client') ?? process.env.WOW_CLIENT_PATH;
if (!client) {
  console.error('Pass --client /path/to/wow or set WOW_CLIENT_PATH to your 3.3.5a install.');
  process.exit(1);
}

const outDir = path.resolve(valueAfter('--out') ?? process.env.WOW_DATA_OUT ?? 'public/data');
const derived = defaultDalaranTiles();
const tiles = parseTileWindow(
  valueAfter('--tiles') ?? `${derived.minX}-${derived.maxX},${derived.minY}-${derived.maxY}`,
);
const textureSize = Number(valueAfter('--texture-size') ?? '512');

const result = extractDalaran({
  client: path.resolve(client),
  outDir,
  locale: valueAfter('--locale') ?? process.env.WOW_LOCALE,
  tiles,
  textureSize: Number.isFinite(textureSize) ? textureSize : 512,
  log: (message) => {
    console.log(message);
  },
});

console.log(`Spawn ${result.manifest.spawn.x.toFixed(1)}, ${result.manifest.spawn.y.toFixed(1)}, ${result.manifest.spawn.z.toFixed(1)}`);
console.log(`${result.warnings.length} warning(s). Run npm run dev and open the site.`);
