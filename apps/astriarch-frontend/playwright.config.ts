import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright configuration for Astriarch E2E tests.
 *
 * Prerequisites (run before `test:e2e`):
 *   docker-compose up -d mongodb   (or have Mongo already running on port 27017)
 *
 * The config starts both the backend and the frontend dev servers automatically
 * when running Playwright, so you do NOT need to start them manually.
 *
 * Port assignments (deliberately non-overlapping with normal dev ports):
 *   Frontend : http://localhost:4173  (Vite dev server)
 *   Backend  : http://localhost:8002  (test-only instance)
 *
 * Environment variables used:
 *   PUBLIC_BACKEND_HTTP_URL  – backend HTTP base URL for the frontend
 *   PUBLIC_BACKEND_WS_URL    – backend WS URL for the frontend
 *   TEST_BACKEND_PORT        – port the backend listens on (default 8002)
 */

const BACKEND_PORT = process.env.TEST_BACKEND_PORT ?? '8002';
const BACKEND_HTTP = `http://localhost:${BACKEND_PORT}`;
const BACKEND_WS = `ws://localhost:${BACKEND_PORT}`;
const FRONTEND_PORT = '4173';
const FRONTEND_URL = `http://localhost:${FRONTEND_PORT}`;

/** Visual baselines and the device audit: lobby dates render the same on every machine. */
const SCREEN_WALK_CONTEXT = { locale: 'en-US', timezoneId: 'America/Los_Angeles' } as const;

export default defineConfig({
	testDir: './e2e',
	// e2e/perf has its own config (playwright.perf.config.ts) and Vitest unit
	// specs (*.spec.ts) that Playwright must not collect.
	testIgnore: ['perf/**'],
	globalSetup: './e2e/global-setup.ts',
	globalTeardown: './e2e/global-teardown.ts',
	// Run scenario files in parallel; tests within a file run serially by default.
	fullyParallel: false,
	forbidOnly: !!process.env.CI,
	retries: process.env.CI ? 2 : 0,
	workers: 1,
	reporter: [['html', { open: 'never' }], ['list']],

	use: {
		baseURL: FRONTEND_URL,
		trace: 'on-first-retry',
		screenshot: 'only-on-failure',
		video: 'on-first-retry'
	},

	projects: [
		{
			name: 'chromium',
			// e2e/visual and e2e/audit run only in their own projects below
			// (`pnpm test:visual`, `pnpm test:audit`).
			testIgnore: ['perf/**', 'visual/**', 'audit/**'],
			use: { ...devices['Desktop Chrome'] }
		},
		// WebKit (Safari's engine) for the touch, slider and planet-header scenarios
		// (docs/plan_mobile_responsive.md, R10). Needs `playwright install webkit` once. Steps
		// that drive multi-touch through the Chrome DevTools Protocol run in Chromium only.
		{
			name: 'webkit',
			testMatch: [
				'scenarios/scenario-t-*.spec.ts',
				'scenarios/scenario-r-*.spec.ts',
				'scenarios/scenario-u-*.spec.ts'
			],
			use: { ...devices['Desktop Safari'] }
		},
		// Desktop visual baselines (docs/plan_mobile_responsive.md, Phase 1): a regression
		// guard so mobile/tablet layout work leaves the desktop UI unchanged.
		...(
			[
				['visual-desktop-1280', { width: 1280, height: 720 }],
				['visual-desktop-1920', { width: 1920, height: 1080 }]
			] as const
		).map(([name, viewport]) => ({
			name,
			testMatch: 'visual/**/*.spec.ts',
			testIgnore: ['perf/**'],
			snapshotPathTemplate: '{testDir}/visual/__screenshots__/{projectName}/{arg}-{platform}{ext}',
			expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.002 } },
			use: { ...devices['Desktop Chrome'], ...SCREEN_WALK_CONTEXT, viewport }
		})),
		// Phone and tablet visual baselines (Phase 6): one per layout the rules produce:
		// compact portrait (smallest phone), compact landscape (phone), portrait tablet.
		// Chromium with the device profiles, like the audit (WebKit is not installed).
		...(
			[
				['visual-iphone-se', devices['iPhone SE']],
				['visual-iphone-15-landscape', devices['iPhone 15 landscape']],
				['visual-ipad-mini', devices['iPad Mini']]
			] as const
		).map(([name, device]) => ({
			name,
			testMatch: 'visual/**/*.spec.ts',
			testIgnore: ['perf/**'],
			snapshotPathTemplate: '{testDir}/visual/__screenshots__/{projectName}/{arg}-{platform}{ext}',
			expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.002 } },
			use: { ...device, ...SCREEN_WALK_CONTEXT, browserName: 'chromium' as const }
		})),
		// Device layout audit (docs/plan_mobile_responsive.md, Phase 2). Records findings in
		// audit-results/ and never fails on them. Device profiles (viewport, pixel ratio,
		// touch, isMobile) run in Chromium: WebKit is not installed for this suite.
		...(
			[
				['audit-iphone-se', devices['iPhone SE']],
				['audit-iphone-15', devices['iPhone 15']],
				['audit-iphone-15-landscape', devices['iPhone 15 landscape']],
				['audit-pixel-7', devices['Pixel 7']],
				['audit-ipad-mini', devices['iPad Mini']],
				['audit-ipad-mini-landscape', devices['iPad Mini landscape']],
				['audit-ipad-pro-11-landscape', devices['iPad Pro 11 landscape']],
				[
					'audit-desktop-1280',
					{ ...devices['Desktop Chrome'], viewport: { width: 1280, height: 720 } }
				]
			] as const
		).map(([name, device]) => ({
			name,
			testMatch: 'audit/**/*.spec.ts',
			testIgnore: ['perf/**'],
			use: { ...device, ...SCREEN_WALK_CONTEXT, browserName: 'chromium' as const }
		}))
	],

	webServer: [
		// 1. Backend — started first so it is ready when the frontend connects.
		{
			command: `pnpm --filter astriarch-engine build && PORT=${BACKEND_PORT} NODE_ENV=test pnpm --filter astriarch-backend dev`,
			url: `${BACKEND_HTTP}/api/health`,
			timeout: 90_000,
			reuseExistingServer: !process.env.CI,
			env: {
				PORT: BACKEND_PORT,
				WS_PORT: BACKEND_PORT,
				NODE_ENV: 'test',
				// Allow the e2e frontend origin; the backend's default/.env list only has the
				// normal dev ports, so the lobby's HTTP fetches would fail CORS and log errors.
				CORS_ORIGIN_LIST: FRONTEND_URL,
				// Inherit Mongo connection from environment or fall back to local dev DB.
				MONGODB_CONNECTION_STRING:
					process.env.MONGODB_CONNECTION_STRING ?? 'mongodb://localhost:27017/astriarch_v2_test'
			}
		},
		// 2. Frontend — uses Vite dev server on a dedicated port, pointed at the test backend.
		{
			command: `PUBLIC_BACKEND_HTTP_URL=${BACKEND_HTTP} PUBLIC_BACKEND_WS_URL=${BACKEND_WS} pnpm --filter astriarch-frontend dev --port ${FRONTEND_PORT}`,
			url: FRONTEND_URL,
			timeout: 30_000,
			reuseExistingServer: !process.env.CI
		}
	]
});
