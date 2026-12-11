import { useEthereumAccount } from '@hyperlane-xyz/widgets';
import { useQuery } from '@tanstack/react-query';
import { isAddress } from 'viem';
import { useReadContract } from 'wagmi';
import { useMultiProvider } from '../../chains/hooks';

// Note: Chainalysis stopped updating its public on-chain oracle in March 2026.
// Set NEXT_PUBLIC_SANCTIONS_API_URL (e.g. https://eaglevirtual.com) to check via
// an HTTPS sanctions API instead, or NEXT_PUBLIC_SANCTIONS_ORACLE_ADDRESS to
// point at another maintained isSanctioned(address) contract.
// https://go.chainalysis.com/chainalysis-oracle-docs.html
const ORACLE_ABI = [
  {
    inputs: [
      {
        internalType: 'address',
        name: 'addr',
        type: 'address',
      },
    ],
    name: 'isSanctioned',
    outputs: [
      {
        internalType: 'bool',
        name: '',
        type: 'bool',
      },
    ],
    stateMutability: 'view',
    type: 'function',
  },
] as const;
const DEFAULT_ORACLE_ADDRESS = '0x40C57923924B5c5c5455c48D93317139ADDaC8fb';
const SANCTIONS_API_TIMEOUT_MS = 5_000;

function resolveOracleAddress(): `0x${string}` {
  const custom = (process.env.NEXT_PUBLIC_SANCTIONS_ORACLE_ADDRESS || '').trim();
  return isAddress(custom) ? custom : DEFAULT_ORACLE_ADDRESS;
}

export async function fetchSanctionsApiStatus(
  address: string,
  apiUrl: string,
): Promise<boolean> {
  let base: URL;
  try {
    base = new URL(apiUrl.trim());
  } catch {
    throw new Error('Invalid NEXT_PUBLIC_SANCTIONS_API_URL');
  }
  if (base.protocol !== 'https:' || base.username || base.password) {
    throw new Error(
      'NEXT_PUBLIC_SANCTIONS_API_URL must use https without embedded credentials',
    );
  }
  const basePath = base.pathname.replace(/\/+$/, '');
  const endpoint = new URL(base.origin);
  endpoint.pathname = `${basePath}/v1/check/${encodeURIComponent(address)}`;
  endpoint.searchParams.set('only', 'sanctions');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SANCTIONS_API_TIMEOUT_MS);
  try {
    const res = await fetch(endpoint.toString(), {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Sanctions API HTTP ${res.status}`);
    const data = (await res.json()) as {
      sanctions?: { complete?: unknown; status?: unknown };
    };
    if (data?.sanctions?.complete !== true) {
      throw new Error('Sanctions API returned incomplete coverage');
    }
    const status = data.sanctions.status;
    if (status === 'SANCTIONED') return true;
    if (status === 'NONE' || status === 'UNSANCTIONED') return false;
    throw new Error('Sanctions API returned unrecognized status');
  } finally {
    clearTimeout(timer);
  }
}

export function useIsAccountChainalysisSanctioned() {
  const multiProvider = useMultiProvider();
  const evmAddress = useEthereumAccount(multiProvider).addresses[0]?.address;
  const validAddress = evmAddress && isAddress(evmAddress) ? evmAddress : undefined;
  const apiUrl = (process.env.NEXT_PUBLIC_SANCTIONS_API_URL || '').trim();

  const apiCheck = useQuery({
    queryKey: ['sanctionsApiCheck', apiUrl, validAddress],
    queryFn: () => fetchSanctionsApiStatus(validAddress!, apiUrl),
    enabled: Boolean(apiUrl && validAddress),
    staleTime: 60_000,
    retry: false,
  });

  const sanctioned = useReadContract({
    abi: ORACLE_ABI,
    functionName: 'isSanctioned',
    args: [validAddress ?? '0x'],
    chainId: 1,
    address: resolveOracleAddress(),
    query: { enabled: !apiUrl && Boolean(validAddress) },
  });

  if (apiUrl) return Boolean(apiCheck.data);
  return !!sanctioned.data;
}
