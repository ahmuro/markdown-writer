//! PDF export.
//!
//! The frontend fills a print-only container with the rendered document and
//! hides the editor UI via `@media print`. We then print the main webview.
//! On Linux this goes straight to a PDF file through WebKitGTK's print
//! operation (no dialog). On macOS it opens the print panel with the same
//! margins and orientation; other platforms get the system print dialog.
//!
//! WebKit ignores CSS `@page` margin boxes, so page numbers are stamped
//! onto the finished PDF afterwards.

use serde::Deserialize;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfOptions {
    /// Where the PDF goes (Linux; elsewhere the print dialog asks).
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    pub path: String,
    /// GTK paper name: "iso_a4", "na_letter", "na_legal", "iso_a5", "iso_a3"
    #[cfg_attr(not(any(target_os = "linux", target_os = "macos")), allow(dead_code))]
    pub paper: String,
    pub landscape: bool,
    /// Margins in millimetres: top, right, bottom, left
    pub margins: [f64; 4],
    /// Stamp "n / total" centred in the bottom margin (Linux).
    #[serde(default)]
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    pub page_numbers: bool,
    /// The print job's name (macOS: the file name the PDF button suggests).
    #[serde(default)]
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub title: String,
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn export_pdf(window: tauri::WebviewWindow, options: PdfOptions) -> Result<(), String> {
    use std::cell::RefCell;
    use std::rc::Rc;
    use webkit2gtk::PrintOperationExt;

    let (tx, mut rx) = tauri::async_runtime::channel::<Result<(), String>>(3);
    // WebKit always reports back, but if it ever doesn't, the export ends
    // with an error instead of waiting forever.
    let tx_timeout = tx.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(120));
        let _ = tx_timeout.try_send(Err("PDF export took too long and was stopped.".into()));
    });
    let uri = format!(
        "file://{}",
        percent_encoding::utf8_percent_encode(&options.path, percent_encoding::NON_ALPHANUMERIC)
            .to_string()
            .replace("%2F", "/")
    );

    let path = options.path.clone();
    let bottom_margin = options.margins[2];
    let page_numbers = options.page_numbers;

    window
        .with_webview(move |wv| {
            let webview = wv.inner();
            let op = webkit2gtk::PrintOperation::new(&webview);

            let settings = gtk::PrintSettings::new();
            // GTK names its file printer `_("Print to File")`, translated
            // into the desktop's language, and WebKit finds the printer by
            // that name, so ask GTK's translations for it ("Imprimir a un
            // archivo" in Spanish).
            settings.set_printer(&gtk::glib::dgettext(Some("gtk30"), "Print to File"));
            settings.set(gtk::PRINT_SETTINGS_OUTPUT_FILE_FORMAT, Some("pdf"));
            settings.set(gtk::PRINT_SETTINGS_OUTPUT_URI, Some(&uri));
            op.set_print_settings(&settings);

            let setup = gtk::PageSetup::new();
            setup.set_paper_size(&gtk::PaperSize::new(Some(&options.paper)));
            setup.set_orientation(if options.landscape {
                gtk::PageOrientation::Landscape
            } else {
                gtk::PageOrientation::Portrait
            });
            let [t, r, b, l] = options.margins;
            setup.set_top_margin(t, gtk::Unit::Mm);
            setup.set_right_margin(r, gtk::Unit::Mm);
            setup.set_bottom_margin(b, gtk::Unit::Mm);
            setup.set_left_margin(l, gtk::Unit::Mm);
            op.set_page_setup(&setup);

            // Keep the operation alive until WebKit reports it finished.
            let keep: Rc<RefCell<Option<webkit2gtk::PrintOperation>>> = Rc::new(RefCell::new(Some(op.clone())));

            let tx_fail = tx.clone();
            op.connect_failed(move |_, err| {
                let _ = tx_fail.try_send(Err(err.to_string()));
            });
            let keep_done = keep.clone();
            op.connect_finished(move |_| {
                let _ = tx.try_send(Ok(()));
                keep_done.borrow_mut().take();
            });

            op.print();
        })
        .map_err(|e| e.to_string())?;

    rx.recv().await.unwrap_or_else(|| Err("PDF export was interrupted".into()))?;
    if page_numbers {
        tauri::async_runtime::spawn_blocking(move || stamp_page_numbers(&path, bottom_margin))
            .await
            .map_err(|e| e.to_string())??;
    }
    Ok(())
}

/// Advance widths (1/1000 em) of the Helvetica glyphs a page label uses.
#[cfg(target_os = "linux")]
fn helvetica_width(label: &str) -> f64 {
    label.chars().map(|c| if c.is_ascii_digit() { 556.0 } else { 278.0 }).sum()
}

/// A page attribute, looked up through the page tree if the page inherits it.
#[cfg(target_os = "linux")]
fn page_attr<'a>(doc: &'a lopdf::Document, page_id: lopdf::ObjectId, key: &[u8]) -> Option<&'a lopdf::Object> {
    let mut dict = doc.get_dictionary(page_id).ok()?;
    for _ in 0..32 {
        if let Ok(value) = dict.get(key) {
            return doc.dereference(value).ok().map(|(_, o)| o);
        }
        let parent = dict.get(b"Parent").and_then(lopdf::Object::as_reference).ok()?;
        dict = doc.get_dictionary(parent).ok()?;
    }
    None
}

/// Stamp "n / total" centred in each page's bottom margin, in grey 9 pt
/// Helvetica (a standard PDF font, so nothing is embedded). Single-page
/// documents are left alone.
#[cfg(target_os = "linux")]
pub fn stamp_page_numbers(path: &str, bottom_margin_mm: f64) -> Result<(), String> {
    use lopdf::{dictionary, Document, Object, Stream};

    let err = |e: lopdf::Error| format!("Adding page numbers failed: {e}");
    let mut doc = Document::load(path).map_err(err)?;
    let pages = doc.get_pages();
    let total = pages.len();
    if total < 2 {
        return Ok(());
    }
    let font_id = doc.add_object(dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica",
        "Encoding" => "WinAnsiEncoding",
    });
    const FONT: &str = "MdwPageNumber";
    const SIZE: f64 = 9.0;
    let bottom = bottom_margin_mm * 72.0 / 25.4;

    for (n, page_id) in pages {
        let rect: Vec<f64> = page_attr(&doc, page_id, b"MediaBox")
            .and_then(|o| o.as_array().ok())
            .map(|a| a.iter().filter_map(|v| v.as_float().ok().map(f64::from)).collect())
            .unwrap_or_default();
        let [x0, y0, x1, _] = rect[..] else { continue };
        let label = format!("{n} / {total}");
        let x = (x0 + x1) / 2.0 - helvetica_width(&label) * SIZE / 2000.0;
        let y = y0 + (bottom / 2.0 - SIZE * 0.35).max(SIZE);

        // Register the font in the page's resources (possibly shared).
        let resources = doc.get_or_create_resources(page_id).and_then(Object::as_dict_mut).map_err(err)?;
        let fonts_ref = match resources.get(b"Font") {
            Ok(Object::Reference(id)) => Some(*id),
            Ok(Object::Dictionary(_)) => None,
            _ => {
                resources.set("Font", lopdf::Dictionary::new());
                None
            }
        };
        let fonts = match fonts_ref {
            Some(id) => doc.get_dictionary_mut(id).map_err(err)?,
            None => doc
                .get_or_create_resources(page_id)
                .and_then(Object::as_dict_mut)
                .and_then(|r| r.get_mut(b"Font"))
                .and_then(Object::as_dict_mut)
                .map_err(err)?,
        };
        fonts.set(FONT, Object::Reference(font_id));

        // Wrap the page in q … Q so its graphics state can't leak into ours.
        let mut contents: Vec<Object> = doc.get_page_contents(page_id).into_iter().map(Object::Reference).collect();
        let open = doc.add_object(Stream::new(lopdf::Dictionary::new(), b"q\n".to_vec()));
        let stamp = format!("Q\nq BT /{FONT} {SIZE} Tf 0.45 g {x:.2} {y:.2} Td ({label}) Tj ET Q\n");
        let close = doc.add_object(Stream::new(lopdf::Dictionary::new(), stamp.into_bytes()));
        contents.insert(0, Object::Reference(open));
        contents.push(Object::Reference(close));
        doc.get_dictionary_mut(page_id).map_err(err)?.set("Contents", contents);
    }

    // Write beside the original, then swap it in.
    let tmp = format!("{path}.part");
    doc.save(&tmp).map_err(|e| format!("Adding page numbers failed: {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("Adding page numbers failed: {e}")
    })
}

/// macOS: the print panel, whose PDF button saves the file. Tauri's own
/// `print()` always prints edge to edge, so the print job is set up here, as
/// wry does it but with the paper, orientation and margins from the PDF
/// options and the document's name.
/// TODO: dialog-free export would give the job a save-to-file disposition.
#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn export_pdf(window: tauri::WebviewWindow, options: PdfOptions) -> Result<(), String> {
    window
        .with_webview(move |wv| {
            use objc2_app_kit::{NSPaperOrientation, NSPrintInfo};
            use objc2_foundation::{NSSize, NSString};
            use objc2_web_kit::WKWebView;

            const PT_PER_MM: f64 = 72.0 / 25.4;
            // Portrait sizes in points.
            let paper = match options.paper.as_str() {
                "iso_a4" => Some((210.0 * PT_PER_MM, 297.0 * PT_PER_MM)),
                "na_letter" => Some((612.0, 792.0)),
                "na_legal" => Some((612.0, 1008.0)),
                "iso_a5" => Some((148.0 * PT_PER_MM, 210.0 * PT_PER_MM)),
                "iso_a3" => Some((297.0 * PT_PER_MM, 420.0 * PT_PER_MM)),
                _ => None,
            };
            // SAFETY: on macOS the handle is the window's WKWebView, which
            // outlives this closure (run on the main thread).
            unsafe {
                let webview = &*(wv.inner() as *const WKWebView);
                let Some(ns_window) = webview.window() else { return };
                let info = NSPrintInfo::sharedPrintInfo();
                // The paper goes in portrait; turning it afterwards swaps
                // its width and height.
                info.setOrientation(NSPaperOrientation::Portrait);
                if let Some((width, height)) = paper {
                    info.setPaperSize(NSSize { width, height });
                }
                info.setOrientation(if options.landscape {
                    NSPaperOrientation::Landscape
                } else {
                    NSPaperOrientation::Portrait
                });
                let [top, right, bottom, left] = options.margins;
                info.setTopMargin(top * PT_PER_MM);
                info.setRightMargin(right * PT_PER_MM);
                info.setBottomMargin(bottom * PT_PER_MM);
                info.setLeftMargin(left * PT_PER_MM);
                let op = webview.printOperationWithPrintInfo(&info);
                if !options.title.is_empty() {
                    let title = NSString::from_str(&options.title);
                    op.setJobTitle(Some(&*title));
                }
                op.setCanSpawnSeparateThread(true);
                op.runOperationModalForWindow_delegate_didRunSelector_contextInfo(
                    &ns_window,
                    None,
                    None,
                    std::ptr::null_mut(),
                );
            }
        })
        .map_err(|e| e.to_string())
}

/// Elsewhere: the system print dialog.
#[cfg(not(any(target_os = "linux", target_os = "macos")))]
#[tauri::command]
pub async fn export_pdf(window: tauri::WebviewWindow, options: PdfOptions) -> Result<(), String> {
    let _ = options;
    window.print().map_err(|e| e.to_string())
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use lopdf::{content::Content, dictionary, Document, Object, Stream};

    /// A minimal PDF with `pages` pages that share one resources dictionary.
    fn sample(pages: usize) -> Document {
        let mut doc = Document::with_version("1.4");
        let pages_id = doc.new_object_id();
        let resources = doc.add_object(dictionary! {});
        let kids: Vec<Object> = (0..pages)
            .map(|_| {
                let content = doc.add_object(Stream::new(dictionary! {}, b"1 0 0 -1 0 842 cm".to_vec()));
                doc.add_object(dictionary! {
                    "Type" => "Page", "Parent" => pages_id, "Contents" => content, "Resources" => resources,
                })
                .into()
            })
            .collect();
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages", "Kids" => kids, "Count" => pages as i64,
                "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
            }),
        );
        let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", catalog);
        doc
    }

    fn page_ops(doc: &Document, n: u32) -> Vec<String> {
        let page = doc.get_pages()[&n];
        let content = Content::decode(&doc.get_page_content(page)).unwrap();
        content.operations.iter().map(|op| format!("{} {:?}", op.operator, op.operands)).collect()
    }

    #[test]
    fn stamps_every_page_and_isolates_graphics_state() {
        let dir = std::env::temp_dir().join(format!("mdw-stamp-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("doc.pdf");
        sample(3).save(&path).unwrap();

        super::stamp_page_numbers(path.to_str().unwrap(), 20.0).unwrap();

        let doc = Document::load(&path).unwrap();
        for n in 1..=3u32 {
            let ops = page_ops(&doc, n);
            assert_eq!(ops.first().map(String::as_str), Some("q []"), "page {n}: {ops:?}");
            let shown = ops.iter().find(|o| o.starts_with("Tj")).expect("a text-show op");
            assert!(shown.contains(&format!("{n} / 3")), "page {n}: {shown}");
            // The original flip transform is closed off before the stamp.
            let flip = ops.iter().position(|o| o.starts_with("cm")).unwrap();
            let restore = ops.iter().position(|o| o == "Q []").unwrap();
            assert!(flip < restore && restore < ops.iter().position(|o| o.starts_with("BT")).unwrap());
        }
        let page = doc.get_dictionary(doc.get_pages()[&1]).unwrap();
        let res = doc.dereference(page.get(b"Resources").unwrap()).unwrap().1.as_dict().unwrap();
        assert!(res.get(b"Font").unwrap().as_dict().unwrap().has(b"MdwPageNumber"));
        assert!(!dir.join("doc.pdf.part").exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn leaves_single_page_documents_alone() {
        let dir = std::env::temp_dir().join(format!("mdw-stamp1-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("one.pdf");
        sample(1).save(&path).unwrap();
        let before = std::fs::read(&path).unwrap();
        super::stamp_page_numbers(path.to_str().unwrap(), 20.0).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), before);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
