import { browser } from '$app/env';
import * as env from '$app/env/public';

// Environment configuration for the frontend application
export interface EnvironmentConfig {
	backend: {
		httpUrl: string;
		wsUrl: string;
	};
	isDev: boolean;
	isProd: boolean;
	enableClientModelChecksumValidation: boolean;
	logEventChainDesyncErrors: boolean;
}

// Fallbacks used outside the browser (e.g. prerendering) when no URL is configured
const FALLBACK_BACKEND_HTTP_URL = 'http://localhost:8001';
const FALLBACK_BACKEND_WS_URL = 'ws://localhost:8001';

/**
 * With no PUBLIC_BACKEND_* configured, the backend is assumed to be served from the
 * same origin as the page (the Docker frontend's nginx proxies /api and /ws to it).
 * This lets players on a LAN open http://<host-ip>:3000 with no config changes.
 */
export function resolveBackendUrls(
	publicEnv: {
		PUBLIC_BACKEND_HTTP_URL: string | undefined;
		PUBLIC_BACKEND_WS_URL: string | undefined;
	},
	location: Pick<Location, 'origin' | 'protocol' | 'host'> | undefined
): { httpUrl: string; wsUrl: string } {
	const sameOriginHttpUrl = location ? location.origin : FALLBACK_BACKEND_HTTP_URL;
	let sameOriginWsUrl = FALLBACK_BACKEND_WS_URL;
	if (location) {
		const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
		sameOriginWsUrl = `${protocol}//${location.host}/ws`;
	}
	return {
		httpUrl: publicEnv.PUBLIC_BACKEND_HTTP_URL || sameOriginHttpUrl,
		wsUrl: publicEnv.PUBLIC_BACKEND_WS_URL || sameOriginWsUrl
	};
}

/**
 * Get the current environment configuration
 * This reads from environment variables and provides sensible defaults
 */
function createEnvironmentConfig(): EnvironmentConfig {
	// Get backend URLs from environment variables
	const { httpUrl: backendHttpUrl, wsUrl: backendWsUrl } = resolveBackendUrls(
		env,
		browser ? window.location : undefined
	);

	// Determine environment
	const isDev = env['PUBLIC_NODE_ENV'] === 'development' || (!env['PUBLIC_NODE_ENV'] && browser);
	const isProd = env['PUBLIC_NODE_ENV'] === 'production';

	// Enable client model checksum validation (disabled by default, can be enabled for debugging)
	const enableClientModelChecksumValidation = env['PUBLIC_ENABLE_CHECKSUM_VALIDATION'] === 'true';

	// Enable event chain desync error logging (disabled by default, useful for development)
	const logEventChainDesyncErrors = env['PUBLIC_LOG_EVENT_CHAIN_DESYNCS'] === 'true';

	return {
		backend: {
			httpUrl: backendHttpUrl,
			wsUrl: backendWsUrl
		},
		isDev,
		isProd,
		enableClientModelChecksumValidation,
		logEventChainDesyncErrors
	};
}

// Export the configuration instance
export const config = createEnvironmentConfig();

// Helper functions for common URLs
export function getBackendHttpUrl(): string {
	return config.backend.httpUrl;
}

export function getBackendWsUrl(): string {
	return config.backend.wsUrl;
}

export function getApiUrl(path: string = ''): string {
	const baseUrl = getBackendHttpUrl();
	const normalizedPath = path.startsWith('/') ? path : `/${path}`;
	return `${baseUrl}/api${normalizedPath}`;
}

export function getHealthCheckUrl(): string {
	return getApiUrl('/health');
}

// Debug function to log current configuration (only in development)
export function logConfiguration(): void {
	if (config.isDev && browser) {
		console.log('🔧 Environment Configuration:', {
			backend: config.backend,
			environment: config.isDev ? 'development' : config.isProd ? 'production' : 'unknown'
		});
	}
}
