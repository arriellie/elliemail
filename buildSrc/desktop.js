/**
 * Script to build desktop release versions of the app.
 */
import "./ts6-preload.js"
import os from "node:os"
import { checkArchitectureIsSupported, getCanonicalPlatformName, getTutanotaAppVersion, measure } from "./buildUtils.js"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Argument, Option, program } from "commander"
import { BlockList } from "node:net"
import { runPreflightCheck } from "./runPreflightCheck.js"
import { getStockAppVariantFromStage } from "../src/applications/common/misc/AppBranding.js"

const __dirname = dirname(fileURLToPath(import.meta.url))
const projectRoot = join(__dirname, "..")
const tutaTestUrl = new URL("https://app.test.tuta.com")
const tutaAppUrl = new URL("https://app.tuta.com")

await program
	.usage('[options] [test|prod|local|release|host <url>], "release" is default (options with optional values go after the stage)')
	.description("Main build tool for distributable tuta desktop artifacts.")
	.addArgument(new Argument("stage").choices(["test", "prod", "local", "host", "release"]).default("release").argOptional())
	.addArgument(new Argument("host").argOptional())
	.addOption(new Option("-A, --app <type>", "app to build").choices(["mail", "calendar"]).default("mail"))
	.option("-e, --existing", "Use existing prebuilt Webapp files in /build/")
	.option("-p, --platform <platform>", "For which platform to build: linux|win|mac", process.platform)
	.option("-a, --architecture <architecture>", "For which CPU architecture to build: x64|arm_64|universal", process.arch)
	// provide both options so that we can be explicit and default to signed
	.option("--signed", "Whether desktop client checks the signature on update", true)
	.option("--no-signed", "DO NOT check desktop client signature. Dangerous!")
	.addOption(
		new Option(
			"-c,--custom-desktop-release [mode]",
			"use if manually building desktop client from source. the client doesn't check for or install updates.",
		)
			.preset("")
			.choices(["", "localhost"]),
	)
	.option("-d,--disable-minify", "disable minification", false)
	.option("--production-apis", "for test/snapshot builds, use the production API host while keeping the test app identity", false)
	.option("-u,--unpacked", "don't pack the app into an installer", false)
	.option("-o,--out-dir <outDir>", "where to copy the client")
	.action(async (stage, host, opts) => {
		if ((stage === "host" && host == null) || (stage !== "host" && host != null)) {
			program.outputHelp()
			process.exit(1)
		}

		opts.stage = stage ?? "release"
		opts.host = host

		runPreflightCheck()

		if (opts.customDesktopRelease != null) {
			// if --signed wasn't explicitly passed, turn off singing for custom builds
			if (program.getOptionValueSource("signed") === "default") {
				opts.signed = false
			}
			const updateDescription = opts.customDesktopRelease === "localhost" ? "updates from localhost" : "no updates"
			console.log(`Custom desktop release (${updateDescription}, signed ${opts.signed})`)
			opts.platform = process.platform
		}

		opts.platform = getCanonicalPlatformName(opts.platform)

		if (!checkArchitectureIsSupported(opts.platform, opts.architecture)) {
			throw new Error(`Platform ${opts.platform} on ${opts.architecture} is not supported`)
		}
		const hostDescription = opts.host ? ` (${opts.host})` : ""

		// Safeguard against accidentally disabling signature checking.
		// JENKINS_HOME is *not* propagated to containers but "JENKINS_URL" is.
		if (Boolean(process.env["JENKINS_URL"]) && opts.signed !== true) {
			throw new Error("Building in Jenkins but not checking for signature on update! Check the parameters to desktop.js")
		}

		console.log(`Building desktop client (dist) ${opts.platform}-${opts.architecture} ${opts.stage}${hostDescription} signed ${opts.signed}`)

		await doBuild(opts)
	})
	.parseAsync(process.argv)

/**
 * @import {ArchParam} from "./DesktopBuilder.js"
 *
 * @typedef Opts
 * @type {object}
 * @property stage {"release" | "test" | "prod" | "local" | "host" }
 * @property [host] {string}
 * @property platform {import("./buildUtils.js").CanonicalPlatformName}
 * @property architecture {ArchParam}
 * @property app {StockAppId}
 * @property unpacked {boolean}
 * @property signed {boolean}
 * @property [existing] {boolean}
 * @property [customDesktopRelease] {"" | "localhost"}
 * @property [disableMinify] {boolean}
 * @property [productionApis] {boolean}
 * @property [outDir] {string}
 */

/** @param opts {Opts} */
async function doBuild(opts) {
	try {
		const { buildWebapp } = await import("./buildWebapp.js")
		measure()
		const version = await getTutanotaAppVersion()

		if (opts.existing) {
			console.log("Found existing option (-e). Skipping Webapp build.")
		} else {
			if (opts.disableMinify) {
				console.warn("Minification is disabled")
			}
			await buildWebapp({
				version,
				measure,
				minify: !opts.disableMinify,
				projectDir: projectRoot,
				app: opts.app,
			})
		}

		await buildDesktopClient(version, opts)

		const now = new Date(Date.now()).toTimeString().substring(0, 5)
		console.log(`\nBuild time: ${measure()}s (${now})`)
		process.exit(0)
	} catch (e) {
		console.error("\nBuild error:", e)
		process.exit(1)
	}
}

/**
 * @param version {string}
 * @param opts {Opts}
 */
async function buildDesktopClient(
	version,
	{ stage, host, platform, architecture, app, customDesktopRelease, unpacked, outDir, disableMinify, productionApis, signed },
) {
	const { buildDesktop } = await import("./DesktopBuilder.js")
	const { createEnvAndBootstrap } = await import("./buildWebapp.js")
	const custom = customDesktopRelease != null
	const localhostUpdates = customDesktopRelease === "localhost"
	const productionUpdates = new URL("/desktop", tutaAppUrl).toString()
	const testUpdates = new URL("/desktop", tutaTestUrl).toString()

	/** @type {import("./DesktopBuilder.js").BuildDesktopParam} */
	const desktopBaseOpts = {
		projectRoot,
		version,
		platform,
		architecture,
		app,
		updateUrl: custom ? "" : productionUpdates,
		enableUpstreamDesktopReleaseTracking: custom,
		nameSuffix: "",
		notarize: false,
		outDir,
		unpacked,
		disableMinify,
		networkDebugging: localhostUpdates,
		signed,
	}
	if (localhostUpdates) desktopBaseOpts.updateUrl = "http://localhost:9000/desktop"
	const stockAppVariant = getStockAppVariantFromStage(stage)

	if (stage === "release") {
		await createEnvAndBootstrap(tutaAppUrl.origin, platform, false, app, stockAppVariant)
		await buildDesktop({ ...desktopBaseOpts, notarize: !custom })
		if (!custom) {
			await createEnvAndBootstrap(tutaTestUrl.origin, platform, false, app, "test")
			await buildDesktop({ ...desktopBaseOpts, nameSuffix: "-test", updateUrl: testUpdates })
		}
	} else if (stage === "prod") {
		await createEnvAndBootstrap(tutaAppUrl.origin, platform, false, app, stockAppVariant)
		await buildDesktop({ ...desktopBaseOpts, updateUrl: custom ? desktopBaseOpts.updateUrl : "http://localhost:9000/desktop" })
	} else if (stage === "test") {
		await createEnvAndBootstrap(productionApis ? tutaAppUrl.origin : tutaTestUrl.origin, platform, true, app, stockAppVariant)
		await buildDesktop({
			...desktopBaseOpts,
			nameSuffix: "-test",
			updateUrl: custom ? desktopBaseOpts.updateUrl : productionApis ? "" : testUpdates,
			networkDebugging: true,
		})
	} else {
		if (stage === "local") {
			// The same address must work on the host, VMs, and other machines on the LAN.
			const addr = privateIpv4Address() ?? Object.values(os.networkInterfaces())[0]?.[0].address
			if (addr == null) {
				throw new Error("Unable to pick auto-update address, please specify manually with 'host'")
			}
			host = `http://${addr}:9000`
		}
		await createEnvAndBootstrap(host, platform, true, app, stockAppVariant)
		await buildDesktop({
			...desktopBaseOpts,
			nameSuffix: "-snapshot",
			updateUrl: custom ? desktopBaseOpts.updateUrl : `${host}/desktop/desktop-snapshot`,
			networkDebugging: true,
		})
	}
}

/**
 * @param address {string}
 * @return {boolean}
 */
function isPrivateIpv4Address(address) {
	const privateRanges = new BlockList()
	privateRanges.addRange("10.0.0.0", "10.255.255.255")
	privateRanges.addRange("172.16.0.0", "172.31.255.255")
	privateRanges.addRange("192.168.0.0", "192.168.255.255")
	return privateRanges.check(address, "ipv4")
}

/** @return {string|undefined} */
function privateIpv4Address() {
	return Object.values(os.networkInterfaces())
		.map((net) => net?.find((a) => a.family === "IPv4"))
		.filter((net) => net != null)
		.filter((net) => !net.internal && isPrivateIpv4Address(net.address))[0]?.address
}
