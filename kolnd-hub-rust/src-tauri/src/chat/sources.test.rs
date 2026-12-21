//! Testes co-localizados do encoder PNG mínimo e conversões BGRA→RGBA usadas
//! nas miniaturas/ícones do seletor de fontes do Chat.

use super::*;

fn read_u32_be(bytes: &[u8], offset: usize) -> u32 {
    u32::from_be_bytes([
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3],
    ])
}

/// Extrai os chunks PNG e confere o CRC de cada um.
fn png_chunks(png: &[u8]) -> Vec<(String, Vec<u8>)> {
    assert_eq!(&png[..8], &PNG_SIGNATURE);
    let mut chunks = Vec::new();
    let mut offset = 8;
    while offset < png.len() {
        let len = read_u32_be(png, offset) as usize;
        let kind = &png[offset + 4..offset + 8];
        let data_start = offset + 8;
        let data_end = data_start + len;
        let crc_expected = read_u32_be(png, data_end);
        let crc_actual = crc32(&png[offset + 4..data_end]);
        assert_eq!(crc_actual, crc_expected, "CRC inválido no chunk");
        chunks.push((
            String::from_utf8_lossy(kind).into_owned(),
            png[data_start..data_end].to_vec(),
        ));
        offset = data_end + 4;
    }
    assert_eq!(offset, png.len());
    chunks
}

/// Decodifica um stream zlib restrito a blocos DEFLATE "stored" (o que o
/// encoder gera) e devolve os bytes originais.
fn inflate_stored_zlib(zlib: &[u8]) -> Vec<u8> {
    assert!(zlib.len() >= 6);
    assert_eq!(&zlib[..2], &[0x78, 0x01]);
    let mut out = Vec::new();
    let mut offset = 2;
    loop {
        let header = zlib[offset];
        offset += 1;
        assert_eq!(header & 0b0000_0110, 0, "bloco deveria ser stored");
        let len = u16::from_le_bytes([zlib[offset], zlib[offset + 1]]) as usize;
        let nlen = u16::from_le_bytes([zlib[offset + 2], zlib[offset + 3]]);
        assert_eq!(!(len as u16), nlen);
        offset += 4;
        out.extend_from_slice(&zlib[offset..offset + len]);
        offset += len;
        if header & 1 == 1 {
            break;
        }
    }
    let adler = read_u32_be(zlib, offset);
    assert_eq!(adler, adler32(&out));
    assert_eq!(offset + 4, zlib.len());
    out
}

#[test]
fn crc32_e_adler32_conferem_vetores_conhecidos() {
    assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
    assert_eq!(adler32(b"Wikipedia"), 0x11E6_0398);
    assert_eq!(adler32(b""), 1);
}

#[test]
fn encode_png_gera_ihdr_idat_iend_validos_e_roundtrip_dos_pixels() {
    let width = 3u32;
    let height = 2u32;
    let rgba = vec![
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, // linha 0
        13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, // linha 1
    ];
    let png = encode_png_rgba(width, height, &rgba).unwrap();
    let chunks = png_chunks(&png);
    assert_eq!(chunks.len(), 3);
    assert_eq!(chunks[0].0, "IHDR");
    assert_eq!(chunks[0].1.len(), 13);
    assert_eq!(read_u32_be(&chunks[0].1, 0), width);
    assert_eq!(read_u32_be(&chunks[0].1, 4), height);
    assert_eq!(&chunks[0].1[8..], &[8, 6, 0, 0, 0]);
    assert_eq!(chunks[1].0, "IDAT");
    assert_eq!(chunks[2].0, "IEND");
    assert!(chunks[2].1.is_empty());

    let raw = inflate_stored_zlib(&chunks[1].1);
    assert_eq!(
        raw.len(),
        (width as usize) * (height as usize) * 4 + height as usize
    );
    // Cada linha começa com filtro 0 e contém os pixels RGBA originais.
    let row_bytes = width as usize * 4;
    for row in 0..height as usize {
        let row_start = row * (row_bytes + 1);
        assert_eq!(raw[row_start], 0);
        assert_eq!(
            &raw[row_start + 1..row_start + 1 + row_bytes],
            &rgba[row * row_bytes..(row + 1) * row_bytes]
        );
    }
}

#[test]
fn encode_png_rejeita_dimensoes_e_tamanhos_invalidos() {
    assert!(encode_png_rgba(0, 1, &[]).is_none());
    assert!(encode_png_rgba(1, 0, &[]).is_none());
    assert!(encode_png_rgba(2, 2, &[0; 4]).is_none());
    assert!(encode_png_rgba(1, 1, &[0; 5]).is_none());
    assert!(encode_png_rgba(1, 1, &[0; 4]).is_some());
}

#[test]
fn encode_png_suporta_mais_de_um_bloco_stored() {
    // 128 × 128 RGBA = 65.664 bytes crus (com filtros) > 65.535 → 2 blocos.
    let width = 128u32;
    let height = 128u32;
    let rgba = vec![0xABu8; (width * height * 4) as usize];
    let png = encode_png_rgba(width, height, &rgba).unwrap();
    let chunks = png_chunks(&png);
    let raw = inflate_stored_zlib(&chunks[1].1);
    assert_eq!(raw.len(), (width * height * 4) as usize + height as usize);
    assert_eq!(raw[1], 0xAB);
}

#[test]
fn png_data_url_usa_prefixo_e_base64_valido() {
    let rgba = vec![255, 0, 0, 255];
    let url = png_data_url(1, 1, &rgba).unwrap();
    assert!(url.starts_with("data:image/png;base64,"));
    let encoded = &url["data:image/png;base64,".len()..];
    let decoded = crate::system::base64_decode(encoded).unwrap();
    assert_eq!(&decoded[..8], &PNG_SIGNATURE);
    assert!(png_data_url(0, 0, &[]).is_none());
}

#[test]
#[ignore = "smoke manual: enumera telas/janelas reais via Win32/GDI"]
fn smoke_enumera_fontes_reais() {
    let sources = enumerate_display_sources(4);
    assert!(!sources.is_empty(), "deveria listar ao menos uma tela");
    assert!(sources.iter().any(|source| source.is_screen == Some(true)));
    for source in &sources {
        assert!(source.id.starts_with("screen:") || source.id.starts_with("window:"));
        if let Some(url) = &source.thumbnail_data_url {
            assert!(url.starts_with("data:image/png;base64,"));
            let encoded = &url["data:image/png;base64,".len()..];
            let decoded = crate::system::base64_decode(encoded).unwrap();
            assert_eq!(&decoded[..8], &PNG_SIGNATURE);
        }
    }
}

#[test]
fn bgra_para_rgba_converte_canais_e_alfa() {
    let bgra = [10, 20, 30, 0, 40, 50, 60, 128];
    assert_eq!(
        bgra_to_rgba_opaque(&bgra),
        vec![30, 20, 10, 255, 60, 50, 40, 255]
    );
    assert_eq!(
        bgra_to_rgba_icon(&bgra),
        vec![30, 20, 10, 255, 60, 50, 40, 128]
    );
    // Alfa zerado com RGB zero continua transparente; com cor vira opaco.
    assert_eq!(
        bgra_to_rgba_icon(&[0, 0, 0, 0, 1, 2, 3, 0]),
        vec![0, 0, 0, 0, 3, 2, 1, 255]
    );
}
