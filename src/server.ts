import type {
  ActionGetResponse,
  ActionPostRequest,
  ActionsJson,
  CompletedAction,
  NextAction,
  NextActionPostRequest,
  TransactionResponse,
} from '@solana/actions-spec';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

import { loadConfig } from './config.js';
import { NETWORK_CHAIN_IDS } from './constants.js';
import { stringifyJson } from './json.js';
import { createIntentToken, verifyIntentToken } from './intent.js';
import {
  parsePublicAccountBody,
} from './security.js';
import {
  getCancellationReceipt,
  prepareCancellation,
  scanWallet,
} from './solana.js';

const config = loadConfig();
const MAX_BODY_BYTES = 64 * 1024;

function commonHeaders(): Record<string, string> {
  return {
    'Access-Control-Allow-Headers':
      'Content-Type, Authorization, Content-Encoding, Accept-Encoding',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json; charset=utf-8',
    'X-Action-Version': '2.4',
    'X-Blockchain-Ids': NETWORK_CHAIN_IDS[config.network],
  };
}

function sendJson(
  response: ServerResponse,
  status: number,
  body: unknown,
): void {
  response.writeHead(status, commonHeaders());
  response.end(stringifyJson(body));
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      throw new Error('Request body exceeds 64 KiB');
    }
    chunks.push(buffer);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

function requestOrigin(request: IncomingMessage): string {
  const forwardedProto = request.headers['x-forwarded-proto'];
  const proto =
    typeof forwardedProto === 'string'
      ? forwardedProto.split(',')[0]?.trim()
      : undefined;
  const protocol = proto || 'http';
  const host = request.headers.host ?? `${config.host}:${config.port}`;
  return `${protocol}://${host}`;
}

function actionMetadata(request: IncomingMessage): ActionGetResponse {
  return {
    type: 'action',
    icon: `${requestOrigin(request)}/icon.svg`,
    title: 'CancelProof: stop a Solana recurring payment',
    description:
      'Review and cancel one existing subscription or allowance. Your wallet signs; CancelProof never receives keys or sends funds.',
    label: 'Prepare cancellation',
  };
}

function routeParts(pathname: string): {
  allowance: string | null;
  kind: 'action' | 'allowances' | 'receipt' | 'unknown';
  wallet: string | null;
} {
  const parts = pathname.split('/').filter(Boolean);
  if (parts[0] === 'api' && parts[1] === 'wallet' && parts[3] === 'allowances') {
    return {
      allowance: null,
      kind: 'allowances',
      wallet: parts[2] ?? null,
    };
  }
  if (parts[0] === 'api' && parts[1] === 'actions' && parts[2] === 'cancel') {
    return {
      allowance: parts[3] ?? null,
      kind: 'action',
      wallet: null,
    };
  }
  if (parts[0] === 'api' && parts[1] === 'actions' && parts[2] === 'receipt') {
    return {
      allowance: null,
      kind: 'receipt',
      wallet: null,
    };
  }
  return { allowance: null, kind: 'unknown', wallet: null };
}

function queryInteger(url: URL, name: string): number | undefined {
  const value = url.searchParams.get(name);
  if (value === null) return undefined;
  if (!/^(0|[1-9][0-9]*)$/u.test(value)) {
    throw new Error(`${name} must be a non-negative integer`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`${name} exceeds the safe integer range`);
  }
  return parsed;
}

async function handleActionPost(
  request: IncomingMessage,
  allowance: string,
): Promise<TransactionResponse> {
  const body = (await readJson(request)) as ActionPostRequest;
  const wallet = parsePublicAccountBody(body);
  const prepared = await prepareCancellation(
    config.rpcUrl,
    wallet,
    allowance,
    config.network,
  );
  const receipt = new URL('/api/actions/receipt', requestOrigin(request));
  const intent = createIntentToken(
    {
      action: prepared.action,
      expiresAt: Math.floor(Date.now() / 1_000) + 300,
      messageHash: prepared.transactionIntentHash,
      network: config.network,
      owner: wallet,
      targetAllowance: allowance,
    },
    config.intentSecret,
  );
  receipt.searchParams.set('intent', intent);

  return {
    type: 'transaction',
    transaction: prepared.transaction,
    message: prepared.message,
    links: {
      next: {
        type: 'post',
        href: `${receipt.pathname}${receipt.search}`,
      },
    },
  };
}

async function handleReceiptPost(
  request: IncomingMessage,
  url: URL,
): Promise<NextAction> {
  const body = (await readJson(request)) as NextActionPostRequest;
  const account = parsePublicAccountBody(body);
  const transactionSignature =
    (typeof body.signature === 'string' && body.signature.trim()) ||
    url.searchParams.get('signature')?.trim();
  if (!transactionSignature) {
    throw new Error('Receipt callback requires the transaction signature');
  }
  const intent = verifyIntentToken(
    url.searchParams.get('intent') ?? '',
    config.intentSecret,
  );
  if (intent.owner !== account) {
    throw new Error('Receipt account does not match the cancellation signer');
  }

  const receipt = await getCancellationReceipt(
    config.rpcUrl,
    intent.owner,
    intent.targetAllowance,
    transactionSignature,
    intent.network,
    intent.action,
    intent.messageHash,
  );

  if (receipt.error !== null) {
    return {
      type: 'action',
      icon: `${requestOrigin(request)}/icon.svg`,
      title: 'Cancellation failed on-chain',
      description: `The transaction failed and no cancellation was verified: ${JSON.stringify(receipt.error)}. Review ${receipt.explorerUrl}`,
      label: 'Failed',
      disabled: true,
    };
  }

  if (!receipt.finalized || !receipt.transactionFound) {
    url.searchParams.set('signature', transactionSignature);
    return {
      type: 'action',
      icon: `${requestOrigin(request)}/icon.svg`,
      title: receipt.finalized
        ? 'Cancellation finalized; loading proof'
        : 'Cancellation submitted',
      description:
        receipt.finalized
          ? 'The RPC has finalized the signature but has not returned the transaction bytes yet. Check again to finish intent and state verification.'
          : 'The transaction is still confirming. Check again in a moment.',
      label: 'Check confirmation',
      links: {
        actions: [
          {
            type: 'post',
            href: `${url.pathname}${url.search}`,
            label: 'Check again',
          },
        ],
      },
    };
  }

  if (!receipt.verified) {
    return {
      type: 'action',
      icon: `${requestOrigin(request)}/icon.svg`,
      title: 'Cancellation needs review',
      description: receipt.transactionMatched
        ? `The transaction finalized, but the expected cancellation state was not verified. Review ${receipt.explorerUrl}`
        : `The finalized transaction does not match the prepared cancellation. Review ${receipt.explorerUrl}`,
      label: 'Not verified',
      disabled: true,
    };
  }

  const completed: CompletedAction = {
    type: 'completed',
    icon: `${requestOrigin(request)}/icon.svg`,
    title: 'Cancellation confirmed',
    description:
      receipt.action === 'revoke-now'
        ? `Allowance revoked and verified on-chain. Receipt: ${receipt.explorerUrl}`
        : `Subscription cancellation recorded and verified on-chain. Rescan at or after its recorded expiry to revoke the account. Receipt: ${receipt.explorerUrl}`,
    label: 'Cancelled',
  };
  return completed;
}

const server = createServer(async (request, response) => {
  try {
    if (request.method === 'OPTIONS') {
      response.writeHead(204, commonHeaders());
      response.end();
      return;
    }

    const url = new URL(request.url ?? '/', requestOrigin(request));
    if (request.method === 'GET' && url.pathname === '/health') {
      sendJson(response, 200, {
        custody: 'none',
        network: config.network,
        ok: true,
        program: 'Solana Subscriptions & Allowances',
      });
      return;
    }
    if (request.method === 'GET' && url.pathname === '/actions.json') {
      const actions: ActionsJson = {
        rules: [
          {
            pathPattern: '/api/actions/**',
            apiPath: '/api/actions/**',
          },
        ],
      };
      sendJson(response, 200, actions);
      return;
    }
    if (request.method === 'GET' && url.pathname === '/icon.svg') {
      response.writeHead(200, {
        ...commonHeaders(),
        'Content-Type': 'image/svg+xml',
      });
      response.end(
        '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" rx="96" fill="#111827"/><path d="M256 80 96 144v112c0 96 65 153 160 176 95-23 160-80 160-176V144L256 80Z" fill="#14F195"/><path d="m192 256 44 44 92-104" fill="none" stroke="#111827" stroke-width="32" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      );
      return;
    }

    const route = routeParts(url.pathname);
    if (
      request.method === 'GET' &&
      route.kind === 'allowances' &&
      route.wallet
    ) {
      const limit = queryInteger(url, 'limit');
      const offset = queryInteger(url, 'offset');
      sendJson(
        response,
        200,
        await scanWallet(config.rpcUrl, route.wallet, config.network, {
          ...(limit === undefined ? {} : { limit }),
          ...(offset === undefined ? {} : { offset }),
        }),
      );
      return;
    }
    if (
      request.method === 'GET' &&
      route.kind === 'action' &&
      route.allowance
    ) {
      sendJson(response, 200, actionMetadata(request));
      return;
    }
    if (
      request.method === 'POST' &&
      route.kind === 'action' &&
      route.allowance
    ) {
      sendJson(
        response,
        200,
        await handleActionPost(request, route.allowance),
      );
      return;
    }
    if (request.method === 'POST' && route.kind === 'receipt') {
      sendJson(response, 200, await handleReceiptPost(request, url));
      return;
    }

    sendJson(response, 404, { message: 'Not found' });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    sendJson(response, 400, { message });
  }
});

server.listen(config.port, config.host, () => {
  console.log(
    stringifyJson({
      listening: `http://${config.host}:${config.port}`,
      network: config.network,
      rpcEndpoint: 'omitted',
    }),
  );
});
