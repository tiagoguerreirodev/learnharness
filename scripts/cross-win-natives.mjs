/**
 * cross-win-natives.mjs — make a Windows payload from a Linux/WSL build.
 *
 * `next build` traces native addons for the machine that runs it. Built in
 * WSL, .next/standalone carries Linux packages (sherpa-onnx-linux-x64,
 * @napi-rs/canvas-linux-x64-gnu, …); a Windows install then fails at first
 * use (sherpa: "Could not find sherpa-onnx-node"). On Windows this script
 * does nothing. Elsewhere it runs between smoke-server.mjs and
 * electron-builder in `desktop:win`:
 *
 *   1. Plan: every package in standalone/node_modules whose `os` excludes
 *      win32 is removed. Its platform-neutral parent (the package listing it
 *      as an optional dependency in package-lock.json) supplies the
 *      replacement: that parent's win32-x64 optional dependency, at the
 *      lockfile's exact version and integrity. A Linux-only package without
 *      a Windows counterpart fails the build.
 *   2. Download them with `npm install --os=win32 --cpu=x64` into a
 *      temporary directory and refuse any integrity mismatch. npm refuses a
 *      direct install of another platform's package (EBADPLATFORM); --os
 *      only selects optional dependencies, so the pinned parents are
 *      installed and only their Windows packages are copied.
 *   3. Swap them in as real directories (the NSIS installer flattens
 *      symlinks), then refuse any Linux ELF binary left in the payload or a
 *      broken .next/node_modules external link.
 *   4. Load every replaced addon under Wine with the Windows Electron that
 *      ships (ELECTRON_RUN_AS_NODE, the server's runtime). Wine is required.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const TARGET = { os: "win32", cpu: "x64" };
const ELF_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);

/** True when a package's `os` field rules out the target platform. */
export function excludesPlatform(osField, platform = TARGET.os) {
	if (!Array.isArray(osField) || osField.length === 0) return false;
	if (osField.includes(`!${platform}`)) return true;
	const positives = osField.filter((entry) => !entry.startsWith("!"));
	return positives.length > 0 && !positives.includes(platform);
}

const matches = (field, value) => !Array.isArray(field) || field.length === 0 || (field.includes(value) && !field.includes(`!${value}`));

/**
 * Pure planning step. `installed` lists the payload's top-level packages
 * ({ name, os }); `lock` is package-lock.json. Returns the packages to
 * remove, the exact Windows packages to install and the pinned parents
 * that bring them, or throws.
 */
export function planWindowsNatives(installed, lock) {
	const packages = lock?.packages ?? {};
	const entry = (name) => packages[`node_modules/${name}`];
	const present = new Set(installed.map((pkg) => pkg.name));
	const remove = installed.filter((pkg) => excludesPlatform(pkg.os)).map((pkg) => pkg.name).sort();
	const install = new Map();
	const parentPins = new Map();
	for (const name of remove) {
		const parents = Object.entries(packages)
			.filter(([key, value]) => /^node_modules\/(@[^/]+\/)?[^/]+$/.test(key) && value.optionalDependencies?.[name] !== undefined)
			.map(([key, value]) => ({ name: key.slice("node_modules/".length), ...value }))
			.filter((parent) => present.has(parent.name) && !excludesPlatform(parent.os));
		if (parents.length === 0) throw new Error(`${name} is Linux-only but no platform-neutral package in the payload lists it as an optional dependency`);
		for (const parent of parents) {
			const candidates = Object.keys(parent.optionalDependencies).filter((dep) => {
				const info = entry(dep);
				return info && Array.isArray(info.os) && matches(info.os, TARGET.os) && matches(info.cpu, TARGET.cpu);
			});
			if (candidates.length === 0) throw new Error(`${parent.name} has no ${TARGET.os}-${TARGET.cpu} optional dependency to replace ${name}`);
			if (!parent.version) throw new Error(`package-lock.json has no pinned version for ${parent.name}`);
			parentPins.set(parent.name, { name: parent.name, version: parent.version });
			for (const dep of candidates) {
				const info = entry(dep);
				if (!info.version || !info.integrity) throw new Error(`package-lock.json has no pinned version and integrity for ${dep}`);
				install.set(dep, { name: dep, version: info.version, integrity: info.integrity });
			}
		}
	}
	const byName = (a, b) => a.name.localeCompare(b.name);
	return { remove, install: [...install.values()].sort(byName), parents: [...parentPins.values()].sort(byName) };
}

/** Compare the downloaded tree's hidden lockfile with the pinned entries. */
export function checkDownloaded(wanted, hiddenLock) {
	const packages = hiddenLock?.packages ?? {};
	for (const pkg of wanted) {
		const got = packages[`node_modules/${pkg.name}`];
		if (!got) throw new Error(`npm did not install ${pkg.name}`);
		if (got.version !== pkg.version) throw new Error(`${pkg.name}: got ${got.version}, package-lock.json pins ${pkg.version}`);
		if (got.integrity !== pkg.integrity) throw new Error(`${pkg.name}: integrity ${got.integrity} does not match package-lock.json`);
	}
}

/** Top-level packages (scoped ones included) with their `os` fields. */
function listInstalled(modules) {
	const out = [];
	const read = (dir, name) => {
		const manifest = path.join(dir, "package.json");
		if (!fs.existsSync(manifest)) return;
		out.push({ name, os: JSON.parse(fs.readFileSync(manifest, "utf8")).os });
	};
	for (const item of fs.readdirSync(modules)) {
		if (item.startsWith(".")) continue;
		const dir = path.join(modules, item);
		if (item.startsWith("@")) for (const sub of fs.readdirSync(dir)) read(path.join(dir, sub), `${item}/${sub}`);
		else read(dir, item);
	}
	return out;
}

function findElf(root) {
	const hits = [];
	const walk = (dir) => {
		for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
			const file = path.join(dir, item.name);
			if (item.isSymbolicLink()) continue;
			if (item.isDirectory()) { walk(file); continue; }
			if (!item.isFile()) continue;
			const fd = fs.openSync(file, "r");
			try {
				const head = Buffer.alloc(4);
				if (fs.readSync(fd, head, 0, 4, 0) === 4 && head.equals(ELF_MAGIC)) hits.push(path.relative(root, file));
			} finally { fs.closeSync(fd); }
		}
	};
	walk(root);
	return hits;
}

function brokenLinks(dir) {
	if (!fs.existsSync(dir)) return [];
	const broken = [];
	const walk = (current) => {
		for (const item of fs.readdirSync(current, { withFileTypes: true })) {
			const file = path.join(current, item.name);
			if (item.isSymbolicLink()) { if (!fs.existsSync(file)) broken.push(path.relative(dir, file)); }
			else if (item.isDirectory()) walk(file);
		}
	};
	walk(dir);
	return broken;
}

function run(command, args, options) {
	const result = spawnSync(command, args, { encoding: "utf8", ...options });
	if (result.error) throw result.error;
	if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} exited ${result.status}\n${(result.stderr || result.stdout || "").slice(-2000)}`);
	return result;
}

/** Download the pinned parents for Windows into a temporary npm project. */
function download(parents, wanted, scratch) {
	fs.writeFileSync(path.join(scratch, "package.json"), JSON.stringify({ name: "lh-win-natives", private: true }));
	run("npm", ["install", `--os=${TARGET.os}`, `--cpu=${TARGET.cpu}`, "--ignore-scripts", "--no-audit", "--no-fund", "--no-save",
		...parents.map((pkg) => `${pkg.name}@${pkg.version}`)], { cwd: scratch });
	checkDownloaded(wanted, JSON.parse(fs.readFileSync(path.join(scratch, "node_modules", ".package-lock.json"), "utf8")));
}

// Each probe exercises the addon, not just its loader. Names are the
// platform-neutral parents, resolved from the payload like server code.
const PROBES = {
	"sherpa-onnx-node": `typeof require("sherpa-onnx-node").OfflineRecognizer === "function" ? "recognizer" : (() => { throw new Error("no OfflineRecognizer"); })()`,
	"@napi-rs/canvas": `(() => { const c = require("@napi-rs/canvas").createCanvas(4, 4); c.getContext("2d").fillRect(0, 0, 2, 2); return c.toBuffer("image/png").length + " png bytes"; })()`,
	"@resvg/resvg-js": `new (require("@resvg/resvg-js").Resvg)('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4"/></svg>').render().asPng().length + " png bytes"`,
	sharp: `"libvips " + require("sharp").versions.vips`,
};

/** Load the swapped addons with the Windows Electron under Wine. */
async function wineCheck(standalone, parents, scratch) {
	const wine = spawnSync("wine", ["--version"], { encoding: "utf8" });
	if (wine.error || wine.status !== 0) throw new Error("Wine is required to verify a Windows payload built on Linux/WSL (install wine and retry)");
	const unknown = parents.filter((name) => !PROBES[name]);
	if (unknown.length) throw new Error(`No Wine load probe for ${unknown.join(", ")}; add one to PROBES in scripts/cross-win-natives.mjs`);

	const root = path.resolve(import.meta.dirname, "..");
	const version = createRequire(path.join(root, "package.json"))("electron/package.json").version;
	const { downloadArtifact } = await import("@electron/get");
	const { extract } = await import("@electron-internal/extract-zip");
	const zip = await downloadArtifact({ version, platform: TARGET.os, arch: TARGET.cpu, artifactName: "electron" });
	const electronDir = path.join(scratch, "electron");
	await extract(zip, { dir: electronDir });

	const out = path.join(scratch, "probe-out.json");
	const probe = path.join(standalone, ".cross-win-probe.cjs");
	fs.writeFileSync(probe, [
		`"use strict";`,
		`const results = {};`,
		...parents.map((name) => `try { results[${JSON.stringify(name)}] = { ok: true, detail: ${PROBES[name]} }; } catch (e) { results[${JSON.stringify(name)}] = { ok: false, detail: String(e && e.message).split("\\n")[0] }; }`),
		// Wine breaks Node's stdout pipe; report through a file instead.
		`require("fs").writeFileSync(process.argv[2], JSON.stringify({ platform: process.platform, arch: process.arch, results }));`,
	].join("\n"));
	try {
		const result = spawnSync("wine", [path.join(electronDir, "electron.exe"), probe, out], {
			cwd: standalone, encoding: "utf8", timeout: 300_000, stdio: ["ignore", "ignore", "pipe"],
			env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", WINEDEBUG: "-all" },
		});
		if (!fs.existsSync(out)) throw new Error(`Wine probe produced no result (status ${result.status}${result.error ? `, ${result.error.message}` : ""})\n${(result.stderr || "").slice(-1500)}`);
	} finally { fs.rmSync(probe, { force: true }); }
	const report = JSON.parse(fs.readFileSync(out, "utf8"));
	if (report.platform !== TARGET.os || report.arch !== TARGET.cpu) throw new Error(`Wine probe ran as ${report.platform}-${report.arch}`);
	const failed = Object.entries(report.results).filter(([, r]) => !r.ok);
	for (const [name, r] of Object.entries(report.results)) console.log(`[cross-win-natives]   ${r.ok ? "ok  " : "FAIL"} ${name}: ${r.detail}`);
	if (failed.length) throw new Error(`Windows addons failed to load under Wine: ${failed.map(([name]) => name).join(", ")}`);
}

export async function crossWinNatives({ root = path.resolve(import.meta.dirname, "..") } = {}) {
	const standalone = path.join(root, ".next", "standalone");
	const modules = path.join(standalone, "node_modules");
	if (!fs.existsSync(path.join(standalone, "server.js"))) throw new Error(".next/standalone/server.js missing; run the build and build-server.mjs first");
	const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
	const plan = planWindowsNatives(listInstalled(modules), lock);
	if (plan.remove.length === 0) {
		console.log("[cross-win-natives] no platform-specific packages to replace");
		return plan;
	}
	console.log(`[cross-win-natives] replacing ${plan.remove.join(", ")}`);
	console.log(`[cross-win-natives] with ${plan.install.map((pkg) => `${pkg.name}@${pkg.version}`).join(", ")}`);

	const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-win-natives-"));
	try {
		download(plan.parents, plan.install, scratch);
		for (const name of plan.remove) fs.rmSync(path.join(modules, name), { recursive: true, force: true });
		for (const pkg of plan.install) {
			const dest = path.join(modules, pkg.name);
			fs.rmSync(dest, { recursive: true, force: true });
			fs.cpSync(path.join(scratch, "node_modules", pkg.name), dest, { recursive: true, dereference: true });
		}

		const elf = findElf(standalone);
		if (elf.length) throw new Error(`Linux binaries remain in the Windows payload:\n  ${elf.join("\n  ")}`);
		const broken = brokenLinks(path.join(standalone, ".next", "node_modules"));
		if (broken.length) throw new Error(`Broken external links in .next/node_modules: ${broken.join(", ")}`);
		const sherpa = path.join(modules, "sherpa-onnx-win-x64");
		if (fs.existsSync(path.join(modules, "sherpa-onnx-node")) && !fs.existsSync(path.join(sherpa, "sherpa-onnx.node"))) {
			throw new Error("sherpa-onnx-win-x64/sherpa-onnx.node is missing from the payload");
		}

		await wineCheck(standalone, plan.parents.map((pkg) => pkg.name), scratch);
	} finally {
		fs.rmSync(scratch, { recursive: true, force: true });
	}
	console.log("[cross-win-natives] Windows payload ready");
	return plan;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	if (process.platform === "win32") {
		console.log("[cross-win-natives] building on Windows; native packages already match");
	} else {
		try { await crossWinNatives(); }
		catch (error) {
			console.error(`[cross-win-natives] ${error instanceof Error ? error.message : String(error)}`);
			process.exit(1);
		}
	}
}
