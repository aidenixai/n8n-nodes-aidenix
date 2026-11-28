/// <reference types="jest" />
import { NodeApiError, NodeOperationError } from 'n8n-workflow';
import { Aidenix } from '../Aidenix.node';

interface MockContextOverrides {
	credentials?: { apiToken?: string; baseUrl?: string };
	items?: Array<Record<string, unknown>>;
	parameters?: Array<{
		operation?: string;
		query?: string;
		options?: Record<string, unknown>;
		[key: string]: unknown;
	}>;
	workflowId?: string;
	executionId?: string;
	continueOnFail?: boolean;
	httpRequest?: jest.Mock;
}

function createContext(overrides: MockContextOverrides = {}) {
	const credentials = {
		apiToken: 'test-token',
		baseUrl: 'http://localhost:8080',
		...overrides.credentials,
	};
	const items = overrides.items?.map((json) => ({ json })) ?? [{ json: {} }];
	const parameters = overrides.parameters ?? [
		{ operation: 'businessFit', query: 'jane@example.com', options: {} },
	];

	const httpRequest = overrides.httpRequest ?? jest.fn();
	const node = { name: 'Aidenix', type: 'aidenix', typeVersion: 1 };

	const ctx = {
		getInputData: () => items,
		getCredentials: jest.fn().mockResolvedValue(credentials),
		getWorkflow: () => ({ id: overrides.workflowId ?? 'wf-1' }),
		getExecutionId: () => overrides.executionId ?? 'exec-1',
		getNodeParameter: jest.fn((name: string, i: number, fallback?: unknown) => {
			const p = parameters[i] ?? {};
			if (name === 'operation') return p.operation ?? 'businessFit';
			if (name === 'query') return p.query ?? '';
			if (name === 'options') return p.options ?? fallback ?? {};
			if (name in p) return p[name];
			return fallback;
		}),
		continueOnFail: () => overrides.continueOnFail ?? false,
		getNode: () => node,
		helpers: { httpRequest },
	};

	return { ctx, httpRequest };
}

async function run(ctx: ReturnType<typeof createContext>['ctx']) {
	const node = new Aidenix();
	return node.execute.call(ctx as never);
}

describe('Aidenix node — happy path', () => {
	it('returns the API response as the item json on 200', async () => {
		const apiResponse = {
			job_id: 'job-uuid',
			status: 'completed',
			query: 'jane@example.com',
			fit_score_pct: 82,
			email_subject: 'Quick question',
		};
		const { ctx, httpRequest } = createContext({
			httpRequest: jest.fn().mockResolvedValue(apiResponse),
		});

		const result = await run(ctx);

		expect(result).toHaveLength(1);
		expect(result[0]).toHaveLength(1);
		expect(result[0][0].json).toEqual(apiResponse);
		expect(httpRequest).toHaveBeenCalledTimes(1);
	});

	it('sends the correct method, URL, headers, and body', async () => {
		const { ctx, httpRequest } = createContext({
			httpRequest: jest.fn().mockResolvedValue({ ok: true }),
			parameters: [{ operation: 'businessFit', query: 'jane@example.com', options: {} }],
		});

		await run(ctx);

		expect(httpRequest).toHaveBeenCalledWith(
			expect.objectContaining({
				method: 'POST',
				url: 'http://localhost:8080/api/search/business-fit/run',
				body: { query: 'jane@example.com' },
				json: true,
				headers: expect.objectContaining({
					'X-API-Token': 'test-token',
					'Content-Type': 'application/json',
					'X-Integration-Source': 'n8n',
					'Idempotency-Key': expect.stringMatching(
						/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
					),
				}),
			}),
		);
	});

	it('strips trailing slashes from baseUrl', async () => {
		const { ctx, httpRequest } = createContext({
			credentials: { apiToken: 't', baseUrl: 'http://localhost:8080///' },
			httpRequest: jest.fn().mockResolvedValue({}),
		});

		await run(ctx);

		expect(httpRequest).toHaveBeenCalledWith(
			expect.objectContaining({
				url: 'http://localhost:8080/api/search/business-fit/run',
			}),
		);
	});

	it('processes multiple items in order', async () => {
		const httpRequest = jest
			.fn()
			.mockResolvedValueOnce({ idx: 0 })
			.mockResolvedValueOnce({ idx: 1 })
			.mockResolvedValueOnce({ idx: 2 });

		const { ctx } = createContext({
			items: [{}, {}, {}],
			parameters: [
				{ operation: 'businessFit', query: 'a', options: {} },
				{ operation: 'businessFit', query: 'b', options: {} },
				{ operation: 'businessFit', query: 'c', options: {} },
			],
			httpRequest,
		});

		const result = await run(ctx);

		expect(result[0].map((r) => r.json)).toEqual([{ idx: 0 }, { idx: 1 }, { idx: 2 }]);
		expect(httpRequest).toHaveBeenCalledTimes(3);
	});
});

describe('Aidenix node — retry behavior', () => {
	it('retries on 409 and succeeds on the next attempt', async () => {
		const httpRequest = jest
			.fn()
			.mockRejectedValueOnce({ httpCode: 409, message: 'in progress' })
			.mockResolvedValueOnce({ ok: true });

		const { ctx } = createContext({
			httpRequest,
			parameters: [
				{
					operation: 'businessFit',
					query: 'x',
					options: { maxRetries: 3, retryDelayMs: 0 },
				},
			],
		});

		const result = await run(ctx);

		expect(httpRequest).toHaveBeenCalledTimes(2);
		expect(result[0][0].json).toEqual({ ok: true });
	});

	it('retries on 504 and succeeds on the next attempt', async () => {
		const httpRequest = jest
			.fn()
			.mockRejectedValueOnce({ response: { status: 504 }, message: 'timeout' })
			.mockResolvedValueOnce({ ok: true });

		const { ctx } = createContext({
			httpRequest,
			parameters: [
				{ operation: 'businessFit', query: 'x', options: { maxRetries: 3, retryDelayMs: 0 } },
			],
		});

		const result = await run(ctx);

		expect(httpRequest).toHaveBeenCalledTimes(2);
		expect(result[0][0].json).toEqual({ ok: true });
	});

	it('reuses the same Idempotency-Key across retries', async () => {
		const httpRequest = jest
			.fn()
			.mockRejectedValueOnce({ httpCode: 409 })
			.mockRejectedValueOnce({ httpCode: 409 })
			.mockResolvedValueOnce({ ok: true });

		const { ctx } = createContext({
			httpRequest,
			parameters: [
				{ operation: 'businessFit', query: 'x', options: { maxRetries: 5, retryDelayMs: 0 } },
			],
		});

		await run(ctx);

		const keys = httpRequest.mock.calls.map((c) => c[0].headers['Idempotency-Key']);
		expect(keys).toHaveLength(3);
		expect(new Set(keys).size).toBe(1);
	});

	it('gives up after maxRetries and throws NodeApiError', async () => {
		const httpRequest = jest.fn().mockRejectedValue({ httpCode: 409, message: 'still busy' });

		const { ctx } = createContext({
			httpRequest,
			parameters: [
				{ operation: 'businessFit', query: 'x', options: { maxRetries: 2, retryDelayMs: 0 } },
			],
		});

		await expect(run(ctx)).rejects.toBeInstanceOf(NodeApiError);
		expect(httpRequest).toHaveBeenCalledTimes(3); // initial + 2 retries
	});

	it('does not retry on non-retryable status (e.g. 402 quota exhausted)', async () => {
		const httpRequest = jest.fn().mockRejectedValue({ httpCode: 402, message: 'quota' });

		const { ctx } = createContext({
			httpRequest,
			parameters: [
				{ operation: 'businessFit', query: 'x', options: { maxRetries: 5, retryDelayMs: 0 } },
			],
		});

		await expect(run(ctx)).rejects.toBeInstanceOf(NodeApiError);
		expect(httpRequest).toHaveBeenCalledTimes(1);
	});

	it('does not retry on 451 (contact opted out)', async () => {
		const httpRequest = jest.fn().mockRejectedValue({ httpCode: 451, message: 'opted out' });

		const { ctx } = createContext({
			httpRequest,
			parameters: [
				{ operation: 'businessFit', query: 'x', options: { maxRetries: 5, retryDelayMs: 0 } },
			],
		});

		await expect(run(ctx)).rejects.toBeInstanceOf(NodeApiError);
		expect(httpRequest).toHaveBeenCalledTimes(1);
	});
});

describe('Aidenix node — continueOnFail', () => {
	it('returns an error item instead of throwing when continueOnFail is true', async () => {
		const httpRequest = jest.fn().mockRejectedValue({
			httpCode: 402,
			message: 'quota exceeded',
		});

		const { ctx } = createContext({
			httpRequest,
			continueOnFail: true,
			parameters: [
				{ operation: 'businessFit', query: 'failing-query', options: { retryDelayMs: 0 } },
			],
		});

		const result = await run(ctx);

		expect(result[0]).toHaveLength(1);
		expect(result[0][0].json).toMatchObject({
			error: expect.any(String),
			query: 'failing-query',
			idempotencyKey: expect.any(String),
		});
	});

	it('continues to the next item after a failure with continueOnFail', async () => {
		const httpRequest = jest
			.fn()
			.mockRejectedValueOnce({ httpCode: 402, message: 'quota' })
			.mockResolvedValueOnce({ ok: true });

		const { ctx } = createContext({
			httpRequest,
			continueOnFail: true,
			items: [{}, {}],
			parameters: [
				{ operation: 'businessFit', query: 'first', options: { retryDelayMs: 0 } },
				{ operation: 'businessFit', query: 'second', options: { retryDelayMs: 0 } },
			],
		});

		const result = await run(ctx);

		expect(result[0]).toHaveLength(2);
		expect(result[0][0].json).toMatchObject({ error: expect.any(String), query: 'first' });
		expect(result[0][1].json).toEqual({ ok: true });
	});
});

describe('Aidenix node — idempotency key strategies', () => {
	it('produces the same deterministic key for same (workflow, execution, index, query)', async () => {
		const httpRequest1 = jest.fn().mockResolvedValue({});
		const httpRequest2 = jest.fn().mockResolvedValue({});

		const params = [{ operation: 'businessFit', query: 'same@example.com', options: {} }];

		const { ctx: ctxA } = createContext({
			workflowId: 'wf-X',
			executionId: 'exec-Y',
			parameters: params,
			httpRequest: httpRequest1,
		});
		const { ctx: ctxB } = createContext({
			workflowId: 'wf-X',
			executionId: 'exec-Y',
			parameters: params,
			httpRequest: httpRequest2,
		});

		await run(ctxA);
		await run(ctxB);

		expect(httpRequest1.mock.calls[0][0].headers['Idempotency-Key']).toBe(
			httpRequest2.mock.calls[0][0].headers['Idempotency-Key'],
		);
	});

	it('produces different keys for different queries within the same execution', async () => {
		const httpRequest = jest.fn().mockResolvedValue({});

		const { ctx } = createContext({
			items: [{}, {}],
			parameters: [
				{ operation: 'businessFit', query: 'a@example.com', options: {} },
				{ operation: 'businessFit', query: 'b@example.com', options: {} },
			],
			httpRequest,
		});

		await run(ctx);

		const k0 = httpRequest.mock.calls[0][0].headers['Idempotency-Key'];
		const k1 = httpRequest.mock.calls[1][0].headers['Idempotency-Key'];
		expect(k0).not.toBe(k1);
	});

	it('produces a fresh random key per item when strategy is "random"', async () => {
		const httpRequest = jest.fn().mockResolvedValue({});

		const { ctx } = createContext({
			items: [{}, {}],
			parameters: [
				{
					operation: 'businessFit',
					query: 'a',
					options: { idempotencyStrategy: 'random' },
				},
				{
					operation: 'businessFit',
					query: 'a',
					options: { idempotencyStrategy: 'random' },
				},
			],
			httpRequest,
		});

		await run(ctx);

		const k0 = httpRequest.mock.calls[0][0].headers['Idempotency-Key'];
		const k1 = httpRequest.mock.calls[1][0].headers['Idempotency-Key'];
		expect(k0).not.toBe(k1);
	});

	it('uses the user-supplied key when strategy is "custom"', async () => {
		const httpRequest = jest.fn().mockResolvedValue({});
		const idempotencyValue = ['my', 'explicit', 'uuid', '1234'].join('-');

		const { ctx } = createContext({
			parameters: [
				{
					operation: 'businessFit',
					query: 'q',
					options: { idempotencyStrategy: 'custom', idempotencyKey: idempotencyValue },
				},
			],
			httpRequest,
		});

		await run(ctx);

		expect(httpRequest.mock.calls[0][0].headers['Idempotency-Key']).toBe(idempotencyValue);
	});

	it('throws NodeOperationError if strategy is "custom" but key is empty', async () => {
		const { ctx } = createContext({
			parameters: [
				{
					operation: 'businessFit',
					query: 'q',
					options: { idempotencyStrategy: 'custom', idempotencyKey: '   ' },
				},
			],
		});

		await expect(run(ctx)).rejects.toBeInstanceOf(NodeOperationError);
	});
});

describe('Aidenix node — input validation', () => {
	it('throws NodeOperationError when query is empty', async () => {
		const { ctx } = createContext({
			parameters: [{ operation: 'businessFit', query: '   ', options: {} }],
		});

		await expect(run(ctx)).rejects.toBeInstanceOf(NodeOperationError);
	});

	it('throws NodeOperationError on unknown operation', async () => {
		const { ctx } = createContext({
			parameters: [{ operation: 'somethingElse', query: 'q', options: {} }],
		});

		await expect(run(ctx)).rejects.toBeInstanceOf(NodeOperationError);
	});
});

describe('Aidenix node — intelligence layers', () => {
	it('asks the email layer with only the flags that are on', async () => {
		const httpRequest = jest.fn().mockResolvedValue({ verdict: 'current-likely' });
		const { ctx } = createContext({
			parameters: [
				{
					operation: 'emailIntel',
					email: ' jane@example.com ',
					additionalFields: { enrich: true },
				},
			],
			httpRequest,
		});

		const result = await run(ctx);

		const request = httpRequest.mock.calls[0][0];
		expect(request.method).toBe('GET');
		// выключенный флаг — отсутствие параметра, а не deliverability=false
		expect(request.url).toBe(
			'http://localhost:8080/api/email/intel/jane%40example.com?enrich=true',
		);
		expect(request.headers['X-API-Token']).toBe('test-token');
		expect(request.headers['Idempotency-Key']).toBeUndefined();
		expect(result[0][0].json).toEqual({ verdict: 'current-likely' });
	});

	it('asks the person layer by whatever identifier it was given', async () => {
		const httpRequest = jest.fn().mockResolvedValue({ resolved: true });
		const { ctx } = createContext({
			parameters: [
				{ operation: 'personSignals', person: 'https://linkedin.com/in/jane-doe-12345' },
			],
			httpRequest,
		});

		await run(ctx);

		expect(httpRequest.mock.calls[0][0].url).toBe(
			'http://localhost:8080/api/person/signals/https%3A%2F%2Flinkedin.com%2Fin%2Fjane-doe-12345',
		);
	});

	it('carries both company flags when the map and the model read are requested', async () => {
		const httpRequest = jest.fn().mockResolvedValue({ resolved: true });
		const { ctx } = createContext({
			parameters: [
				{
					operation: 'companySignals',
					company: 'example.com',
					additionalFields: { relationships: true, enrich: true },
				},
			],
			httpRequest,
		});

		await run(ctx);

		expect(httpRequest.mock.calls[0][0].url).toBe(
			'http://localhost:8080/api/company/signals/example.com?relationships=true&enrich=true',
		);
	});

	it('asks for the team with the role filter and the row cap on the query', async () => {
		const httpRequest = jest.fn().mockResolvedValue({ resolved: true });
		const { ctx } = createContext({
			parameters: [
				{
					operation: 'companyPeople',
					company: 'lemlist.com',
					additionalFields: { roles: 'founder,ceo', top: 10 },
				},
			],
			httpRequest,
		});

		await run(ctx);

		expect(httpRequest.mock.calls[0][0].url).toBe(
			'http://localhost:8080/api/company/people/lemlist.com?roles=founder%2Cceo&top=10',
		);
	});

	it('posts person search filters and returns one item per person up to the limit', async () => {
		const httpRequest = jest
			.fn()
			.mockResolvedValue({
				total: 900,
				people: [{ name: 'a' }, { name: 'b' }],
				next_cursor: [1, 'x'],
			});
		const { ctx } = createContext({
			parameters: [
				{
					operation: 'personSearch',
					filters: '{"titles": ["cto"], "new_in_role_days": 90}',
					limit: 2,
					additionalFields: { onlyWithContacts: true },
				},
			],
			httpRequest,
		});

		const result = await run(ctx);

		expect(httpRequest).toHaveBeenCalledTimes(1);
		const call = httpRequest.mock.calls[0][0];
		expect(call.method).toBe('POST');
		expect(call.url).toBe('http://localhost:8080/api/person/search');
		expect(call.body).toEqual({
			filters: { titles: ['cto'], new_in_role_days: 90 },
			limit: 2,
			only_with_contacts: true,
		});
		expect(result[0].map((r) => r.json)).toEqual([{ name: 'a' }, { name: 'b' }]);
	});

	it('follows next_cursor across pages when Return All is on', async () => {
		const page1 = Array.from({ length: 100 }, (_, k) => ({ n: k }));
		const httpRequest = jest
			.fn()
			.mockResolvedValueOnce({ people: page1, next_cursor: [17.2, 'abc'] })
			.mockResolvedValueOnce({ people: [{ n: 100 }], next_cursor: null });
		const { ctx } = createContext({
			parameters: [{ operation: 'personSearch', filters: '{"titles": ["cto"]}', returnAll: true }],
			httpRequest,
		});

		const result = await run(ctx);

		expect(httpRequest).toHaveBeenCalledTimes(2);
		expect(httpRequest.mock.calls[0][0].body.limit).toBe(100);
		expect(httpRequest.mock.calls[0][0].body.cursor).toBeUndefined();
		expect(httpRequest.mock.calls[1][0].body.cursor).toEqual([17.2, 'abc']);
		expect(result[0]).toHaveLength(101);
	});

	it('stops paging as soon as the limit is reached', async () => {
		const httpRequest = jest
			.fn()
			.mockResolvedValueOnce({ people: Array.from({ length: 100 }, () => ({})), next_cursor: [1] })
			.mockResolvedValueOnce({ people: Array.from({ length: 20 }, () => ({})), next_cursor: [2] });
		const { ctx } = createContext({
			parameters: [{ operation: 'personSearch', filters: '{"titles": ["cto"]}', limit: 120 }],
			httpRequest,
		});

		const result = await run(ctx);

		expect(httpRequest).toHaveBeenCalledTimes(2);
		expect(httpRequest.mock.calls[1][0].body.limit).toBe(20);
		expect(result[0]).toHaveLength(120);
	});

	it('refuses person search without filters before spending the request', async () => {
		const httpRequest = jest.fn();
		const { ctx } = createContext({
			parameters: [{ operation: 'personSearch', filters: '{}' }],
			httpRequest,
		});

		await expect(run(ctx)).rejects.toThrow(NodeOperationError);
		expect(httpRequest).not.toHaveBeenCalled();
	});

	it('refuses an empty identifier before spending the request', async () => {
		const httpRequest = jest.fn();
		const { ctx } = createContext({
			parameters: [{ operation: 'companySignals', company: '   ' }],
			httpRequest,
		});

		await expect(run(ctx)).rejects.toBeInstanceOf(NodeOperationError);
		expect(httpRequest).not.toHaveBeenCalled();
	});
});

describe('Aidenix node — batches, account and ICP', () => {
	it('sends the bulk list as a body, not as a path', async () => {
		const httpRequest = jest.fn().mockResolvedValue({ count: 2, results: [] });
		const { ctx } = createContext({
			parameters: [
				{
					operation: 'emailIntelBulk',
					emails: 'one@company.com, two@company.com',
					additionalFields: { deliverability: true, enrich: true },
				},
			],
			httpRequest,
		});

		await run(ctx);

		const request = httpRequest.mock.calls[0][0];
		expect(request.method).toBe('POST');
		expect(request.url).toBe('http://localhost:8080/api/email/intel/bulk');
		expect(request.body).toEqual({
			emails: ['one@company.com', 'two@company.com'],
			deliverability: true,
			enrich: true,
		});
	});

	it('splits the batch on commas and newlines, and keeps the name when given', async () => {
		const httpRequest = jest.fn().mockResolvedValue({ job_id: 'b1', accepted_count: 3 });
		const { ctx } = createContext({
			parameters: [
				{
					operation: 'scoreList',
					items: 'a@x.com,\nb@x.com; c@x.com',
					additionalFields: { batchName: 'Q3 outbound' },
				},
			],
			httpRequest,
		});

		await run(ctx);

		const request = httpRequest.mock.calls[0][0];
		expect(request.url).toBe('http://localhost:8080/api/search/business-fit/batch/submit');
		expect(request.body).toEqual({
			items: ['a@x.com', 'b@x.com', 'c@x.com'],
			name: 'Q3 outbound',
		});
	});

	it('reads every results page when Return All is on, one item per analysis', async () => {
		const httpRequest = jest
			.fn()
			.mockResolvedValueOnce({ items: [{ id: 1 }, { id: 2 }], next_cursor: 'abc' })
			.mockResolvedValueOnce({ items: [{ id: 3 }], next_cursor: null });
		const { ctx } = createContext({
			parameters: [{ operation: 'batchResults', jobId: 'b 1', returnAll: true }],
			httpRequest,
		});

		const result = await run(ctx);

		expect(httpRequest.mock.calls[0][0].url).toBe(
			'http://localhost:8080/api/search/business-fit/batch/b%201/results?limit=100',
		);
		expect(httpRequest.mock.calls[1][0].url).toBe(
			'http://localhost:8080/api/search/business-fit/batch/b%201/results?limit=100&cursor=abc',
		);
		expect(result[0].map((r) => r.json)).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
	});

	it('asks only for the limit when Return All is off', async () => {
		const httpRequest = jest.fn().mockResolvedValue({ items: [{ id: 1 }], next_cursor: 'abc' });
		const { ctx } = createContext({
			parameters: [{ operation: 'batchResults', jobId: 'b1', limit: 1 }],
			httpRequest,
		});

		const result = await run(ctx);

		expect(httpRequest).toHaveBeenCalledTimes(1);
		expect(httpRequest.mock.calls[0][0].url).toBe(
			'http://localhost:8080/api/search/business-fit/batch/b1/results?limit=1',
		);
		expect(result[0]).toHaveLength(1);
	});

	it('reads the account context with no body at all', async () => {
		const httpRequest = jest.fn().mockResolvedValue({ request_remaining: 100 });
		const { ctx } = createContext({
			parameters: [{ operation: 'accountContext' }],
			httpRequest,
		});

		await run(ctx);

		const request = httpRequest.mock.calls[0][0];
		expect(request.method).toBe('GET');
		expect(request.url).toBe('http://localhost:8080/api/users/me/context');
		expect(request.body).toBeUndefined();
	});

	it('passes the website through the body when building a profile', async () => {
		const httpRequest = jest.fn().mockResolvedValue({ id: 7 });
		const { ctx } = createContext({
			parameters: [{ operation: 'buildIcpProfile', websiteUrl: ' https://acme.com ' }],
			httpRequest,
		});

		await run(ctx);

		const request = httpRequest.mock.calls[0][0];
		expect(request.url).toBe('http://localhost:8080/api/website-parser/parse');
		expect(request.body).toEqual({ website_url: 'https://acme.com' });
	});

	it('records an opt-out through the query string', async () => {
		const httpRequest = jest.fn().mockResolvedValue({ status: 'ok' });
		const { ctx } = createContext({
			parameters: [{ operation: 'optOut', contact: 'jane@example.com' }],
			httpRequest,
		});

		await run(ctx);

		const request = httpRequest.mock.calls[0][0];
		expect(request.method).toBe('POST');
		expect(request.url).toBe('http://localhost:8080/api/opt_out/add?contact=jane%40example.com');
	});

	it('refuses an empty batch before spending the request', async () => {
		const httpRequest = jest.fn();
		const { ctx } = createContext({
			parameters: [{ operation: 'scoreList', items: '  ,  ; ' }],
			httpRequest,
		});

		await expect(run(ctx)).rejects.toBeInstanceOf(NodeOperationError);
		expect(httpRequest).not.toHaveBeenCalled();
	});
});
