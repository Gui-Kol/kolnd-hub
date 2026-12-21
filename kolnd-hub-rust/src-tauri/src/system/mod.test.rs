use super::iso8601_utc;
use std::time::{Duration, UNIX_EPOCH};

#[test]
fn iso8601_utc_formata_epoch_e_data_conhecida() {
    assert_eq!(iso8601_utc(UNIX_EPOCH), "1970-01-01T00:00:00.000Z");
    let time = UNIX_EPOCH + Duration::from_millis(1_700_000_000_123);
    assert_eq!(iso8601_utc(time), "2023-11-14T22:13:20.123Z");
}

#[test]
fn now_iso_tem_formato_esperado() {
    let now = super::now_iso();
    assert_eq!(now.len(), 24);
    assert!(now.ends_with('Z'));
    assert_eq!(&now[4..5], "-");
    assert_eq!(&now[10..11], "T");
}

#[test]
fn base64_ida_e_volta() {
    assert_eq!(super::base64_encode(b""), "");
    assert_eq!(super::base64_encode(b"f"), "Zg==");
    assert_eq!(super::base64_encode(b"fo"), "Zm8=");
    assert_eq!(super::base64_encode(b"foo"), "Zm9v");
    assert_eq!(
        super::base64_decode("Zm9vYmFy").as_deref(),
        Some(&b"foobar"[..])
    );
    assert_eq!(super::base64_decode("Zg=="), Some(vec![b'f']));
    assert_eq!(super::base64_decode("invalido!"), None);
    assert_eq!(super::base64_decode("abc"), None);
    assert_eq!(super::base64_decode("Zg=a"), None);
    assert_eq!(super::base64_decode(""), None);
}

#[test]
fn powershell_encoded_e_utf16le() {
    let encoded = super::encode_powershell_script("a");
    assert_eq!(encoded, "YQA=");
    assert_eq!(super::ps_quote("it's"), "it''s");
}
