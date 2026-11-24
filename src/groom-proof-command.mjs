import { STATE_DIRS } from './names.mjs';

// Builtins only: verify the entire baseline-pinned external host BEFORE importing its proof producer.
const PREVIOUS_BOOTSTRAP = "import fs from \"node:fs\";import path from \"node:path\";import os from \"node:os\";import {execFileSync} from \"node:child_process\";import {createHash} from \"node:crypto\";import {pathToFileURL} from \"node:url\";const out=process.argv[1],run=process.argv[2],cli=process.env.HB_CLI;if(!out||!run||!cli)throw Error(\"missing groom proof host or run\");const provenance=JSON.parse(fs.readFileSync(path.join(out,\"provenance.json\"),\"utf8\"));if(provenance.run!==run||provenance.workflow!==\"harness-groom\"||!/^[0-9a-f]{40}$/.test(provenance.baseline||\"\"))throw Error(\"groom proof provenance mismatch\");const git=(...a)=>execFileSync(\"git\",a,{encoding:\"utf8\",windowsHide:true,stdio:[\"ignore\",\"pipe\",\"pipe\"],env:{...process.env,GIT_NO_REPLACE_OBJECTS:\"1\"}}).trim();if(git(\"rev-parse\",\"HEAD\")!==provenance.baseline)throw Error(\"groom proof baseline changed\");const show=(f)=>{for(const d of " + JSON.stringify(STATE_DIRS) + "){try{return git(\"show\",provenance.baseline+\":\"+d+\"/\"+f)}catch{}}throw Error(\"groom proof baseline activation evidence missing\")};const active=JSON.parse(show(\"active.json\")),fingerprint=active.builder?.hostFingerprint;if(active.release!==provenance.release||!/^[0-9a-f]{64}$/.test(fingerprint||\"\"))throw Error(\"groom proof host identity missing\");const host=path.join(process.env.HB_HOME??os.homedir(),\".dev-harness\",\"hosts\",fingerprint),realHost=fs.realpathSync(host),realCheckout=fs.realpathSync(process.cwd()),relative=path.relative(realCheckout,realHost);if(relative===\"\"||(!relative.startsWith(\"..\"+path.sep)&&relative!==\"..\"&&!path.isAbsolute(relative)))throw Error(\"groom proof host is inside checkout\");if(fs.realpathSync(cli)!==fs.realpathSync(path.join(realHost,\"bin\",\"hb.mjs\")))throw Error(\"groom proof HB_CLI differs from pinned host\");const files=[];function walk(rel){for(const e of fs.readdirSync(path.join(realHost,rel),{withFileTypes:true})){if(e.name===\".git\"||e.name===\"node_modules\")continue;const f=rel?rel+\"/\"+e.name:e.name;if(e.isDirectory())walk(f);else{if(!fs.lstatSync(path.join(realHost,f)).isFile())throw Error(\"non-regular host file\");files.push(f)}}}for(const dir of [\"bin\",\"src\",\"components/backlog/lib\"])walk(dir);if(!fs.lstatSync(path.join(realHost,\"package.json\")).isFile())throw Error(\"invalid host package\");files.push(\"package.json\");files.sort();const hash=(v)=>createHash(\"sha256\").update(v).digest(\"hex\"),normal=(f)=>fs.readFileSync(path.join(realHost,f)).toString(\"latin1\").replace(/\\r\\n/g,\"\\n\");const actual=hash(files.map((f)=>f+\"\\0\"+hash(normal(f))+\"\\n\").join(\"\"));if(actual!==fingerprint)throw Error(\"groom proof host fingerprint mismatch\");const mod=await import(pathToFileURL(path.join(realHost,\"src/groom-surface-proof.mjs\")).href);mod.captureGroomSurfaceProof(out,run);";

// Select without importing the unverified host; a dangling link remains the selected path.
const OLD_WORKFLOW_BOOTSTRAP = PREVIOUS_BOOTSTRAP.replace(
  'const host=path.join(process.env.HB_HOME??os.homedir(),".dev-harness","hosts",fingerprint)',
  'const home=process.env.HB_HOME??os.homedir(),current=path.join(home,".hornbook"),old=path.join(home,".dev-harness"),has=(f)=>{try{fs.lstatSync(f);return true}catch(e){if(e.code==="ENOENT")return false;throw e}},host=path.join(has(current)||!has(old)?current:old,"hosts",fingerprint)',
).replace(
  'const mod=await import(pathToFileURL(path.join(realHost,"src/groom-surface-proof.mjs")).href);',
  'const names=await import(pathToFileURL(path.join(realHost,"src/names.mjs")).href);names.assertStoreSeparate(process.cwd(),home);const mod=await import(pathToFileURL(path.join(realHost,"src/groom-surface-proof.mjs")).href);',
);

export const GROOM_SURFACE_PROOF_BOOTSTRAP = OLD_WORKFLOW_BOOTSTRAP.replace('harness-groom', 'hornbook-groom');

const command = (text) => "node --input-type=module -e " + String.fromCharCode(39) + text + String.fromCharCode(39) + ' "$ARTIFACTS_DIR" "$WORKFLOW_ID"';
export const GROOM_SURFACE_PROOF_COMMAND = command(GROOM_SURFACE_PROOF_BOOTSTRAP);

// The command of release hornbook-0.12.163 (sha256 d8ecda9f186bceedd6f708616b146917c335247c16f2effeef6c17d94954ac05): its git helper let git's stderr through.
// It is the current text without the stdio option; the one literal above stays whole because windows-hidden.test.mjs scans it as code.
export const GROOM_SURFACE_PROOF_PREVIOUS_COMMAND = command(PREVIOUS_BOOTSTRAP.replace('stdio:["ignore","pipe","pipe"],', ''));
export const GROOM_SURFACE_PROOF_RECENT_COMMAND = command(PREVIOUS_BOOTSTRAP);

// The commands a groom's started release may end its final gate with and still be recorded after its checkout is gone.
// When the bootstrap changes again, keep the text it replaces here: runs started on that release can still be recorded.
export const GROOM_SURFACE_PROOF_COMMANDS = [GROOM_SURFACE_PROOF_COMMAND, command(OLD_WORKFLOW_BOOTSTRAP), GROOM_SURFACE_PROOF_RECENT_COMMAND, GROOM_SURFACE_PROOF_PREVIOUS_COMMAND];
