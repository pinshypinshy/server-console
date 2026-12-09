// 本物の認証器なしで流れを試すための差し替え。暗号の検証そのものはライブラリの責任なので、ここでは
// 「サービスが渡す期待値（チャレンジ・origin・RP ID）が正しいか」と「結果をどう扱うか」を確かめる。
import type { WebAuthnFns } from "../../src/server/auth/service.ts";

type Calls = { registration: unknown[]; authentication: unknown[] };

let n = 0;
const nextChallenge = () => `challenge-${++n}`;

function makeFake(opts: { verify?: boolean; calls?: Calls } = {}): WebAuthnFns {
  const verified = opts.verify ?? true;
  const calls = opts.calls;
  return {
    generateRegistrationOptions: (async (o: { rpID: string }) =>
      ({ challenge: nextChallenge(), rp: { id: o.rpID, name: "x" } }) as never) as WebAuthnFns["generateRegistrationOptions"],
    generateAuthenticationOptions: (async (o: { rpID: string }) =>
      ({ challenge: nextChallenge(), rpId: o.rpID }) as never) as WebAuthnFns["generateAuthenticationOptions"],
    verifyRegistrationResponse: (async (o: { response: { id: string } }) => {
      calls?.registration.push(o);
      if (!verified) return { verified: false };
      return {
        verified: true,
        registrationInfo: { credential: { id: o.response.id, publicKey: new Uint8Array([1, 2, 3]), counter: 0, transports: ["internal"] } },
      } as never;
    }) as WebAuthnFns["verifyRegistrationResponse"],
    verifyAuthenticationResponse: (async (o: { response: { id: string } }) => {
      calls?.authentication.push(o);
      return { verified, authenticationInfo: { credentialID: o.response.id, newCounter: 1 } } as never;
    }) as WebAuthnFns["verifyAuthenticationResponse"],
  };
}

export const fakeWebAuthn = Object.assign(makeFake, {
  registrationResponse: (id: string) => ({
    id,
    rawId: id,
    type: "public-key",
    response: { clientDataJSON: "x", attestationObject: "x" },
    clientExtensionResults: {},
  }),
  authenticationResponse: (id: string) => ({
    id,
    rawId: id,
    type: "public-key",
    response: { clientDataJSON: "x", authenticatorData: "x", signature: "x" },
    clientExtensionResults: {},
  }),
});
