import { describe, it, expect } from 'vitest';
import { resolveBackendUrls } from './environment';

const noEnv = { PUBLIC_BACKEND_HTTP_URL: undefined, PUBLIC_BACKEND_WS_URL: undefined };

describe('resolveBackendUrls', () => {
	it('uses the page origin over ws:// for an http page', () => {
		const result = resolveBackendUrls(noEnv, {
			origin: 'http://192.168.1.124:3000',
			protocol: 'http:',
			host: '192.168.1.124:3000'
		});
		expect(result).toEqual({
			httpUrl: 'http://192.168.1.124:3000',
			wsUrl: 'ws://192.168.1.124:3000/ws'
		});
	});

	it('uses wss:// for an https page', () => {
		const result = resolveBackendUrls(noEnv, {
			origin: 'https://game.example.com',
			protocol: 'https:',
			host: 'game.example.com'
		});
		expect(result).toEqual({
			httpUrl: 'https://game.example.com',
			wsUrl: 'wss://game.example.com/ws'
		});
	});

	it('lets explicit PUBLIC_BACKEND_* values win over the page origin', () => {
		const result = resolveBackendUrls(
			{
				PUBLIC_BACKEND_HTTP_URL: 'http://backend.example.com:9000',
				PUBLIC_BACKEND_WS_URL: 'ws://backend.example.com:9000'
			},
			{ origin: 'http://192.168.1.124:3000', protocol: 'http:', host: '192.168.1.124:3000' }
		);
		expect(result).toEqual({
			httpUrl: 'http://backend.example.com:9000',
			wsUrl: 'ws://backend.example.com:9000'
		});
	});

	it('falls back to localhost:8001 outside the browser', () => {
		expect(resolveBackendUrls(noEnv, undefined)).toEqual({
			httpUrl: 'http://localhost:8001',
			wsUrl: 'ws://localhost:8001'
		});
	});

	it('treats empty-string env values as unset', () => {
		const result = resolveBackendUrls(
			{ PUBLIC_BACKEND_HTTP_URL: '', PUBLIC_BACKEND_WS_URL: '' },
			{ origin: 'http://host:3000', protocol: 'http:', host: 'host:3000' }
		);
		expect(result).toEqual({ httpUrl: 'http://host:3000', wsUrl: 'ws://host:3000/ws' });
	});
});
