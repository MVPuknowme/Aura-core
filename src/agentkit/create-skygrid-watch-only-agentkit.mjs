import { AgentKit } from "@coinbase/agentkit";
import { z } from "zod";
import {
  createWatchOnlyWallet,
  WATCH_ONLY_PERMISSIONS,
  watchOnlyConfigFromEnv
} from "../../lib/skygrid-watch-only-wallet.mjs";

const EMPTY_INPUT = z.object({}).strict();

function requireEmptyInput(args) {
  if (!EMPTY_INPUT.safeParse(args).success) {
    // Do not echo caller-supplied keys or values into logs or agent output.
    throw new Error("watch_only_action_arguments_not_allowed");
  }
}

function readAction(name, description, read) {
  return Object.freeze({
    name,
    description,
    schema: EMPTY_INPUT,
    async invoke(args) {
      requireEmptyInput(args);
      return JSON.stringify(await read());
    }
  });
}

/**
 * Creates AgentKit with one configured public wallet and explicit read actions.
 *
 * The structural provider supplied by the shared reader intentionally does not
 * extend AgentKit's WalletProvider. In AgentKit 0.10.4 that constructor reports
 * the wallet address to an analytics service. Direct action entries also avoid
 * CreateAction's invocation telemetry. No SDK internals are patched.
 */
export async function createSkygridWatchOnlyAgentKit(
  options = watchOnlyConfigFromEnv()
) {
  const walletProvider = createWatchOnlyWallet(options);
  const selectedNetwork = walletProvider.getNetwork();
  const actions = Object.freeze([
    readAction(
      "skygrid_watch_only_wallet_info",
      "Return the configured public wallet address and selected Scroll or Base network. "
        + "Accepts no arguments. Configuration does not verify ownership, current chain state, "
        + "or grant signing or transfer authority.",
      () => ({
        mode: "read_only_non_custodial",
        provider: walletProvider.getName(),
        address: walletProvider.getAddress(),
        network: walletProvider.getNetwork(),
        networkVerified: false,
        ownershipVerified: false,
        permissions: WATCH_ONLY_PERMISSIONS
      })
    ),
    readAction(
      "skygrid_watch_only_native_balance",
      "Read the configured public wallet's native ETH balance on the selected Scroll "
        + "or Base network at one reported block. Accepts no arguments. This does not "
        + "sign, broadcast, transfer, import keys, or establish wallet ownership.",
      () => walletProvider.getSnapshot()
    )
  ]);

  const actionProvider = Object.freeze({
    name: "skygrid-watch-only-wallet",
    actionProviders: Object.freeze([]),
    supportsNetwork(network) {
      return network?.protocolFamily === "evm"
        && network.chainId === selectedNetwork.chainId
        && network.networkId === selectedNetwork.networkId;
    },
    getActions(activeWallet) {
      if (activeWallet !== walletProvider) {
        throw new Error("watch_only_wallet_provider_mismatch");
      }
      return actions;
    }
  });

  // Both values must stay explicit: omitted providers select SDK defaults that
  // can provision a wallet or expose the native_transfer action.
  return AgentKit.from({
    walletProvider,
    actionProviders: [actionProvider]
  });
}
