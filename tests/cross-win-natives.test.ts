import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkDownloaded, excludesPlatform, planWindowsNatives } from "../scripts/cross-win-natives.mjs";

type LockEntry = { version?: string; integrity?: string; os?: string[]; cpu?: string[]; optionalDependencies?: Record<string, string> };

/** A lockfile shaped like this repo's for the four native parents. */
function lock(extra: Record<string, LockEntry> = {}) {
	const pin = (version: string, osName: string, cpu: string): LockEntry => ({ version, integrity: `sha512-${osName}-${cpu}-${version}`, os: [osName], cpu: [cpu] });
	const packages: Record<string, LockEntry> = {
		"": {},
		"node_modules/sherpa-onnx-node": { version: "2.0.1", optionalDependencies: { "sherpa-onnx-linux-x64": "2.0.1", "sherpa-onnx-win-x64": "2.0.1", "sherpa-onnx-win-arm64": "2.0.1" } },
		"node_modules/sherpa-onnx-linux-x64": pin("2.0.1", "linux", "x64"),
		"node_modules/sherpa-onnx-win-x64": pin("2.0.1", "win32", "x64"),
		"node_modules/sherpa-onnx-win-arm64": pin("2.0.1", "win32", "arm64"),
		"node_modules/@napi-rs/canvas": { version: "1.0.9", optionalDependencies: { "@napi-rs/canvas-linux-x64-gnu": "1.0.9", "@napi-rs/canvas-win32-x64-msvc": "1.0.9" } },
		"node_modules/@napi-rs/canvas-linux-x64-gnu": pin("1.0.9", "linux", "x64"),
		"node_modules/@napi-rs/canvas-win32-x64-msvc": pin("1.0.9", "win32", "x64"),
		"node_modules/@resvg/resvg-js": { version: "2.6.2", optionalDependencies: { "@resvg/resvg-js-linux-x64-gnu": "2.6.2", "@resvg/resvg-js-win32-x64-msvc": "2.6.2" } },
		"node_modules/@resvg/resvg-js-linux-x64-gnu": pin("2.6.2", "linux", "x64"),
		"node_modules/@resvg/resvg-js-win32-x64-msvc": pin("2.6.2", "win32", "x64"),
		"node_modules/sharp": { version: "0.35.5", optionalDependencies: { "@img/sharp-linux-x64": "0.35.5", "@img/sharp-libvips-linux-x64": "1.3.4", "@img/sharp-win32-x64": "0.35.5" } },
		"node_modules/@img/sharp-linux-x64": { ...pin("0.35.5", "linux", "x64"), optionalDependencies: { "@img/sharp-libvips-linux-x64": "1.3.4" } },
		"node_modules/@img/sharp-libvips-linux-x64": pin("1.3.4", "linux", "x64"),
		"node_modules/@img/sharp-win32-x64": pin("0.35.5", "win32", "x64"),
		...extra,
	};
	return { packages };
}

const payload = [
	{ name: "next" },
	{ name: "sherpa-onnx-node" }, { name: "sherpa-onnx-linux-x64", os: ["linux"] },
	{ name: "@napi-rs/canvas" }, { name: "@napi-rs/canvas-linux-x64-gnu", os: ["linux"] },
	{ name: "@resvg/resvg-js" }, { name: "@resvg/resvg-js-linux-x64-gnu", os: ["linux"] },
	{ name: "sharp" }, { name: "@img/sharp-linux-x64", os: ["linux"] }, { name: "@img/sharp-libvips-linux-x64", os: ["linux"] },
];

describe("cross-win-natives planning", () => {
	it("reads os fields, including negations", () => {
		assert.equal(excludesPlatform(undefined), false);
		assert.equal(excludesPlatform([]), false);
		assert.equal(excludesPlatform(["linux"]), true);
		assert.equal(excludesPlatform(["linux", "win32"]), false);
		assert.equal(excludesPlatform(["!win32"]), true);
		assert.equal(excludesPlatform(["!darwin"]), false);
	});

	it("replaces the four Linux natives with their pinned win32-x64 packages", () => {
		const plan = planWindowsNatives(payload, lock());
		assert.deepEqual(plan.remove, [
			"@img/sharp-libvips-linux-x64", "@img/sharp-linux-x64", "@napi-rs/canvas-linux-x64-gnu",
			"@resvg/resvg-js-linux-x64-gnu", "sherpa-onnx-linux-x64",
		]);
		assert.deepEqual(plan.install.map((pkg) => `${pkg.name}@${pkg.version}`), [
			"@img/sharp-win32-x64@0.35.5", "@napi-rs/canvas-win32-x64-msvc@1.0.9",
			"@resvg/resvg-js-win32-x64-msvc@2.6.2", "sherpa-onnx-win-x64@2.0.1",
		]);
		assert.equal(plan.install.find((pkg) => pkg.name === "sherpa-onnx-win-x64")?.integrity, "sha512-win32-x64-2.0.1");
		assert.deepEqual(plan.parents.map((pkg) => `${pkg.name}@${pkg.version}`), [
			"@napi-rs/canvas@1.0.9", "@resvg/resvg-js@2.6.2", "sharp@0.35.5", "sherpa-onnx-node@2.0.1",
		], "npm refuses a direct install of another platform's package; the pinned parents bring them");
	});

	it("removes sharp's Linux libvips without a separate Windows counterpart", () => {
		const plan = planWindowsNatives(payload, lock());
		assert.ok(plan.remove.includes("@img/sharp-libvips-linux-x64"));
		assert.ok(!plan.install.some((pkg) => pkg.name.includes("libvips")), "the Windows sharp package bundles libvips");
	});

	it("leaves a payload without platform packages alone", () => {
		assert.deepEqual(planWindowsNatives([{ name: "next" }, { name: "sharp" }], lock()), { remove: [], install: [], parents: [] });
	});

	it("fails when a Linux-only package has no Windows counterpart", () => {
		const extra = {
			"node_modules/linux-only-addon": { version: "1.0.0", optionalDependencies: { "linux-only-addon-linux-x64": "1.0.0" } },
			"node_modules/linux-only-addon-linux-x64": { version: "1.0.0", integrity: "sha512-x", os: ["linux"], cpu: ["x64"] },
		};
		assert.throws(() => planWindowsNatives([...payload, { name: "linux-only-addon" }, { name: "linux-only-addon-linux-x64", os: ["linux"] }], lock(extra)),
			/linux-only-addon has no win32-x64 optional dependency/);
	});

	it("fails when a Linux-only package has no platform-neutral parent in the payload", () => {
		assert.throws(() => planWindowsNatives([{ name: "sherpa-onnx-linux-x64", os: ["linux"] }], lock()), /no platform-neutral package/);
	});

	it("fails when the lockfile does not pin the Windows package", () => {
		const unpinned = lock({ "node_modules/sherpa-onnx-win-x64": { version: "2.0.1", os: ["win32"], cpu: ["x64"] } });
		assert.throws(() => planWindowsNatives(payload, unpinned), /no pinned version and integrity for sherpa-onnx-win-x64/);
	});
});

describe("cross-win-natives download check", () => {
	const wanted = [{ name: "sherpa-onnx-win-x64", version: "2.0.1", integrity: "sha512-good" }];
	it("accepts the pinned version and integrity", () => {
		checkDownloaded(wanted, { packages: { "node_modules/sherpa-onnx-win-x64": { version: "2.0.1", integrity: "sha512-good" } } });
	});
	it("refuses a missing package, another version, or another integrity", () => {
		assert.throws(() => checkDownloaded(wanted, { packages: {} }), /did not install sherpa-onnx-win-x64/);
		assert.throws(() => checkDownloaded(wanted, { packages: { "node_modules/sherpa-onnx-win-x64": { version: "2.0.2", integrity: "sha512-good" } } }), /got 2\.0\.2/);
		assert.throws(() => checkDownloaded(wanted, { packages: { "node_modules/sherpa-onnx-win-x64": { version: "2.0.1", integrity: "sha512-evil" } } }), /does not match package-lock\.json/);
	});
});
