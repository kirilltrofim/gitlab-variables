use crate::types::{Error, Result};
use crate::util::random;
use base64::{Engine, prelude::BASE64_STANDARD};
use p12_keystore::{Certificate, EncryptionAlgorithm, KeyStore, KeyStoreEntry, MacAlgorithm, PrivateKey, PrivateKeyChain};
use rcgen::{
    CertificateParams, DistinguishedName, DnType, ExtendedKeyUsagePurpose, IsCa, KeyPair, KeyUsagePurpose,
    RsaKeySize, SanType,
};
use serde_json::{Value, json};
use std::net::IpAddr;
use time::{Duration, OffsetDateTime};

#[derive(Debug, PartialEq)]
pub struct CertRequest {
    pub cn: String,
    pub dns: Vec<String>,
    pub days: i64,
    pub key: String,
}

const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
fn password() -> Result<String> {
    let mut out = String::new();
    // хвост диапазона отбрасываем, чтобы все символы выпадали одинаково часто
    let fair = 256 - 256 % ALPHABET.len();
    while out.len() < 32 {
        let mut b = [0];
        random(&mut b)?;
        if usize::from(b[0]) < fair {
            out.push(ALPHABET[usize::from(b[0]) % ALPHABET.len()] as char);
        }
    }
    Ok(out)
}

fn is_ip(s: &str) -> bool {
    s.parse::<IpAddr>().is_ok()
}
/// DNS-имя, можно со звёздочкой в начале
fn is_host(s: &str) -> bool {
    let edge = |b: &u8| b.is_ascii_alphanumeric() || *b == b'_';
    s.strip_prefix("*.").unwrap_or(s).split('.').all(|part| {
        let b = part.as_bytes();
        b.first().is_some_and(edge) && b.last().is_some_and(edge) && b.iter().all(|c| edge(c) || *c == b'-')
    })
}

fn plain(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.trim().into(),
        v => v.to_string(),
    }
}

pub fn parse_request(x: &Value) -> Result<CertRequest> {
    let bad = |m: String| Err(Error::new(400, m));
    let cn = plain(&x["cn"]);
    let mut dns: Vec<String> = vec![];
    for d in x["dns"].as_array().into_iter().flatten().map(plain) {
        if !d.is_empty() && !dns.contains(&d) {
            dns.push(d);
        }
    }
    if cn.is_empty() || cn.encode_utf16().count() > 64 {
        return bad("Имя сертификата: от 1 до 64 символов.".into());
    }
    if let Some(d) = dns.iter().find(|d| !is_ip(d) && !is_host(d)) {
        return bad(format!("«{d}» не похоже на DNS-имя или IP-адрес."));
    }
    let days = match plain(&x["days"]).parse::<i64>() {
        Ok(d @ 1..=3650) => d,
        _ => return bad("Срок: от 1 до 3650 дней.".into()),
    };
    let key = match x["key"].as_str() {
        Some(k @ ("2048" | "4096" | "ec")) => k.into(),
        _ => return bad("Неизвестный тип ключа.".into()),
    };
    Ok(CertRequest { cn, dns, days, key })
}

/// Самоподписанный сертификат с ключом в PKCS#12. Ничего не пишет на диск.
pub fn create_pfx(q: &CertRequest) -> Result<Value> {
    fn fault(e: impl std::fmt::Display) -> Error {
        Error::own(format!("Не удалось создать сертификат: {e}"))
    }
    let keys = match q.key.as_str() {
        "ec" => KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256),
        "4096" => KeyPair::generate_rsa_for(&rcgen::PKCS_RSA_SHA256, RsaKeySize::_4096),
        _ => KeyPair::generate_rsa_for(&rcgen::PKCS_RSA_SHA256, RsaKeySize::_2048),
    }
    .map_err(fault)?;
    let mut p = CertificateParams::default();
    p.distinguished_name = DistinguishedName::new();
    p.distinguished_name.push(DnType::CommonName, q.cn.as_str());
    // клиенты смотрят только на SAN, поэтому CN тоже попадает туда
    let own = (is_ip(&q.cn) || is_host(&q.cn)).then_some(&q.cn);
    for name in own.into_iter().chain(q.dns.iter().filter(|d| Some(*d) != own)) {
        p.subject_alt_names.push(match name.parse() {
            Ok(ip) => SanType::IpAddress(ip),
            Err(_) => SanType::DnsName(name.as_str().try_into().map_err(fault)?),
        });
    }
    // в сертификате время хранится до секунды
    let now = OffsetDateTime::now_utc().replace_nanosecond(0).map_err(fault)?;
    p.not_before = now - Duration::minutes(5);
    p.not_after = now + Duration::days(q.days);
    p.is_ca = IsCa::ExplicitNoCa;
    p.key_usages = vec![KeyUsagePurpose::DigitalSignature];
    if q.key != "ec" {
        p.key_usages.push(KeyUsagePurpose::KeyEncipherment);
    }
    p.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth, ExtendedKeyUsagePurpose::ClientAuth];
    let not_after = p.not_after;
    let cert = p.self_signed(&keys).map_err(fault)?;

    let secret = password()?;
    // localKeyId связывает ключ с сертификатом
    let mut id = [0; 20];
    random(&mut id)?;
    let key = PrivateKey::from_der(&keys.serialize_der()).map_err(fault)?;
    let chain = PrivateKeyChain::new(&id[..], key, [Certificate::from_der(cert.der()).map_err(fault)?]);
    let mut store = KeyStore::new();
    store.add_entry(&q.cn, KeyStoreEntry::PrivateKeyChain(chain));
    let pfx = store
        .writer(&secret)
        .encryption_algorithm(EncryptionAlgorithm::PbeWithHmacSha256AndAes256)
        .encryption_iterations(100_000)
        .mac_algorithm(MacAlgorithm::HmacSha256)
        .mac_iterations(100_000)
        .write()
        .map_err(fault)?;
    Ok(json!({ "pfx": BASE64_STANDARD.encode(pfx), "password": secret, "notAfter": crate::util::iso(not_after) }))
}
