import { EnvironmentId } from "@t3tools/contracts";
import {
  type ConnectionGateway,
  type EnvironmentConnectionPhase,
} from "@t3tools/client-runtime/connection";

export interface SavedRemoteConnection {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly pairingUrl: string;
  readonly displayUrl: string;
  readonly httpBaseUrl: string;
  readonly wsBaseUrl: string;
  readonly bearerToken: string | null;
  readonly authenticationMethod?: "bearer" | "dpop";
  readonly dpopAccessToken?: string;
  readonly relayManaged?: true;
  /**
   * The Hangar environment behind it: a cloud thread's instance, named by its template and
   * left out of the machines the person picks from.
   */
  readonly cloud?: ConnectionGateway;
}

export type RemoteClientConnectionState = EnvironmentConnectionPhase;
