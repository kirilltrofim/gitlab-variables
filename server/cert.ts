import "reflect-metadata";
import { randomInt, X509Certificate } from "node:crypto";
import { isIP } from "node:net";
import * as asn1js from "asn1js";
import * as pkijs from "pkijs";
import * as x509 from "@peculiar/x509";

export type CertRequest = { cn: string; dns: string[]; days: number; key: "2048" | "4096" | "ec" };

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
const password = () => Array.from({ length: 32 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");

const HOST = /^(\*\.)?([a-z0-9_]([a-z0-9_-]*[a-z0-9_])?\.)*[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?$/i;

export function parseRequest(x: any): CertRequest {
  const cn = String(x?.cn ?? "").trim();
  const dns = [
    ...new Set((Array.isArray(x?.dns) ? x.dns : []).map((d: unknown) => String(d).trim()).filter(Boolean)),
  ] as string[];
  const days = Number(x?.days);
  if (!cn || cn.length > 64) throw new Error("Имя сертификата: от 1 до 64 символов.");
  const bad = dns.find((d) => !isIP(d) && !HOST.test(d));
  if (bad) throw new Error(`«${bad}» не похоже на DNS-имя или IP-адрес.`);
  if (!Number.isInteger(days) || days < 1 || days > 3650) throw new Error("Срок: от 1 до 3650 дней.");
  if (!["2048", "4096", "ec"].includes(x?.key)) throw new Error("Неизвестный тип ключа.");
  return { cn, dns, days, key: x.key };
}

/** Самоподписанный сертификат с ключом в PKCS#12. Ничего не пишет на диск. */
export async function createPfx({ cn, dns, days, key }: CertRequest) {
  const alg =
    key === "ec"
      ? { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" }
      : { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256", publicExponent: new Uint8Array([1, 0, 1]), modulusLength: Number(key) };
  const keys = (await crypto.subtle.generateKey(alg, true, ["sign", "verify"])) as CryptoKeyPair;
  // клиенты смотрят только на SAN, поэтому CN тоже попадает туда
  const names = [...new Set([...(isIP(cn) || HOST.test(cn) ? [cn] : []), ...dns])];
  const notBefore = new Date(Date.now() - 5 * 60_000);
  const notAfter = new Date(Date.now() + days * 864e5);
  const usage = x509.KeyUsageFlags.digitalSignature | (key === "ec" ? 0 : x509.KeyUsageFlags.keyEncipherment);
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    name: [{ CN: [cn] }],
    notBefore,
    notAfter,
    keys,
    signingAlgorithm: alg,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(usage, true),
      new x509.ExtendedKeyUsageExtension(["1.3.6.1.5.5.7.3.1", "1.3.6.1.5.5.7.3.2"]),
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey),
      ...(names.length
        ? [
            new x509.SubjectAlternativeNameExtension(
              names.map((value) => ({ type: isIP(value) ? ("ip" as const) : ("dns" as const), value })),
            ),
          ]
        : []),
    ],
  });
  const secret = password();
  const pfx = await pack(cert.rawData, await crypto.subtle.exportKey("pkcs8", keys.privateKey), cn, secret);
  return {
    pfx: pfx.toString("base64"),
    password: secret,
    notAfter: new Date(new X509Certificate(Buffer.from(cert.rawData)).validTo).toISOString(),
  };
}

async function pack(cert: ArrayBuffer, key: ArrayBuffer, name: string, secret: string) {
  const pass = new TextEncoder().encode(secret).buffer as ArrayBuffer;
  const box = {
    password: pass,
    contentEncryptionAlgorithm: { name: "AES-CBC", length: 256 } as any,
    hmacHashAlgorithm: "SHA-256",
    iterationCount: 100_000,
  };
  const id = crypto.getRandomValues(new Uint8Array(20)).buffer;
  // localKeyId связывает ключ с сертификатом
  const attrs = () => [
    new pkijs.Attribute({ type: "1.2.840.113549.1.9.20", values: [new asn1js.BmpString({ value: name })] }),
    new pkijs.Attribute({ type: "1.2.840.113549.1.9.21", values: [new asn1js.OctetString({ valueHex: id })] }),
  ];
  const shrouded = new pkijs.PKCS8ShroudedKeyBag({ parsedValue: pkijs.PrivateKeyInfo.fromBER(key) });
  await (shrouded as any).makeInternalValues(box);
  const content = (bag: pkijs.SafeBag, privacyMode: number) => ({
    privacyMode,
    value: new pkijs.SafeContents({ safeBags: [bag] }),
  });
  const pfx = new pkijs.PFX({
    parsedValue: {
      integrityMode: 0,
      authenticatedSafe: new pkijs.AuthenticatedSafe({
        parsedValue: {
          safeContents: [
            content(new pkijs.SafeBag({ bagId: "1.2.840.113549.1.12.10.1.2", bagValue: shrouded, bagAttributes: attrs() }), 0),
            content(
              new pkijs.SafeBag({
                bagId: "1.2.840.113549.1.12.10.1.3",
                bagValue: new pkijs.CertBag({ parsedValue: pkijs.Certificate.fromBER(cert) }),
                bagAttributes: attrs(),
              }),
              1,
            ),
          ],
        },
      }),
    },
  });
  await pfx.parsedValue!.authenticatedSafe!.makeInternalValues({ safeContents: [{}, box] });
  await pfx.makeInternalValues({
    password: pass,
    iterations: 100_000,
    pbkdf2HashAlgorithm: "SHA-256",
    hmacHashAlgorithm: "SHA-256",
  });
  return Buffer.from(pfx.toSchema().toBER(false));
}
