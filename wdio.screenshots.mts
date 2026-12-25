import { config as baseConfig } from "./wdio.conf.mjs";

export const config: WebdriverIO.Config = {
	...baseConfig,
	specs: ["./e2e-tests/screenshots/screenshots.spec.ts"],
	mochaOpts: {
		...baseConfig.mochaOpts,
		timeout: 300000,
	},
};
