import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createPackage } from "@electron/asar"
import { environmentIdentity, fingerprint, reusableStages, verifyPackagedBootstraps } from "./validation.mjs"

test("resume invalidates checks when source, dependencies, artifacts or environment change", () => {
	const root = mkdtempSync(join(tmpdir(), "ellie-validation-"))
	try {
		for (const path of ["src", "node_modules", "artifacts", ".git", "cache"]) mkdirSync(join(root, path))
		for (const path of ["src/mail.ts", "node_modules/module.js", "artifacts/app"])
			writeFileSync(join(root, path), "original")
		const identity = ["commit", "node-version", "environment"]
		const initial = fingerprint(root, identity)
		writeFileSync(join(root, ".git/log"), "new log")
		writeFileSync(join(root, "cache/log"), "new cache")
		assert.equal(fingerprint(root, identity), initial)
		assert.notEqual(fingerprint(root, [...identity, "changed-toolchain"]), initial)
		for (const path of ["src/mail.ts", "node_modules/module.js", "artifacts/app"]) {
			const before = fingerprint(root, identity)
			utimesSync(join(root, path), new Date(0), new Date(0))
			assert.notEqual(fingerprint(root, identity), before, path)
		}
		const before = fingerprint(root, identity)
		symlinkSync("src/mail.ts", join(root, "link"))
		assert.notEqual(fingerprint(root, identity), before)
	} finally {
		rmSync(root, { recursive: true, force: true })
	}
})

test("only an explicitly resumed, matching, ordered checkpoint can skip stages", () => {
	const stages = ["dependencies", "build", "types", "tests"]
	const state = { fingerprint: "unchanged", completed: ["dependencies", "build"] }
	assert.deepEqual(reusableStages(state, "unchanged", stages, true), state.completed)
	assert.deepEqual(reusableStages(state, "changed", stages, true), [])
	assert.deepEqual(reusableStages(state, "unchanged", stages, false), [])
	assert.deepEqual(reusableStages({ ...state, completed: ["tests"] }, "unchanged", stages, true), [])
	assert.deepEqual(reusableStages(undefined, "unchanged", stages, true), [])
})

test("resume ignores agent invocation metadata but retains build environment changes", () => {
	const first = {
		CODEX_TOOL_CALL_ID: "first",
		CODEX_SESSION_ID: "one",
		FNM_MULTISHELL_PATH: "/one",
		PATH: "/one/bin:/usr/bin",
		NODE_OPTIONS: "--max-old-space-size=4096",
	}
	const second = {
		...first,
		CODEX_TOOL_CALL_ID: "second",
		CODEX_SESSION_ID: "two",
		FNM_MULTISHELL_PATH: "/two",
		PATH: "/two/bin:/usr/bin",
	}
	assert.deepEqual(environmentIdentity(first), environmentIdentity(second))
	assert.notDeepEqual(
		environmentIdentity(first),
		environmentIdentity({ ...second, NODE_OPTIONS: "--max-old-space-size=8192" }),
	)
})

test("checks both release environments and entry points in the packaged app", async () => {
	const root = mkdtempSync(join(tmpdir(), "ellie-bootstrap-"))
	try {
		const input = join(root, "app")
		mkdirSync(input)
		const version = "1.2.3"
		const mode = "Darwin"
		const env = {
			staticUrl: "https://app.tuta.com",
			versionNumber: version,
			mode,
			stockAppId: "mail",
			stockAppVariant: "prod",
		}
		const index = join(input, "index-desktop.js")
		const worker = join(input, `worker-bootstrap-${mode}.js`)
		writeFileSync(index, `globalThis.env = ${JSON.stringify(env, null, 2)}\nimport("./app.js")\n`)
		writeFileSync(worker, `globalThis.env = ${JSON.stringify(env)}\nawait import("./worker.js")\n`)
		writeFileSync(join(input, "app.js"), "export {}")
		writeFileSync(join(input, "worker.js"), "export {}")
		const check = async (name) => {
			const archive = join(root, `${name}.asar`)
			await createPackage(input, archive)
			await verifyPackagedBootstraps(archive, mode, version)
		}
		await check("production")
		writeFileSync(
			worker,
			`globalThis.env = ${JSON.stringify({ ...env, staticUrl: "https://app.test.tuta.com" })}\nawait import("./worker.js")\n`,
		)
		await assert.rejects(check("test-backend"), /worker-bootstrap-Darwin\.js must target the production API/)
		writeFileSync(worker, `globalThis.env = ${JSON.stringify(env)}\nawait import("./worker.js")\n`)
		writeFileSync(index, `globalThis.env = ${JSON.stringify(env, null, 2)}\nimport("./__APP_ENTRY__")\n`)
		await assert.rejects(check("unresolved-entry"), /index-desktop\.js is missing its app\.js import/)
	} finally {
		rmSync(root, { recursive: true, force: true })
	}
})
