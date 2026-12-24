//! Messages the desktop shell shows or sends to the page, in the app's three languages (C18).
//!
//! The page owns the language choice: it sends `setLocale` when it starts and on every switch
//! (`src/infrastructure/desktop/hostLocale.ts`). Until then the shell uses Spanish, the app's
//! default. `{}` in a message is replaced, in order, by [`trf`]'s arguments.

use std::sync::atomic::{AtomicU8, Ordering};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lang {
    Es,
    Gl,
    En,
}

static LANG: AtomicU8 = AtomicU8::new(0);

impl Lang {
    pub fn from_tag(tag: &str) -> Option<Lang> {
        match tag.trim().to_ascii_lowercase().as_str() {
            "es" => Some(Lang::Es),
            "gl" => Some(Lang::Gl),
            "en" => Some(Lang::En),
            _ => None,
        }
    }
}

/// Sets the shell's language from the page's locale id (`es`, `gl`, `en`). Unknown ids are ignored.
pub fn set_lang_tag(tag: &str) -> bool {
    match Lang::from_tag(tag) {
        Some(lang) => {
            LANG.store(lang as u8, Ordering::Relaxed);
            true
        }
        None => false,
    }
}

pub fn lang() -> Lang {
    match LANG.load(Ordering::Relaxed) {
        1 => Lang::Gl,
        2 => Lang::En,
        _ => Lang::Es,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Msg {
    // Shell and file access (host.rs, main.rs)
    StartFailed,
    AppNotFound,
    UnknownCommand,
    NoSourceGiven,
    IfcFilterName,
    OpenIfcTitle,
    AnyFilesFilterName,
    FileNotGranted,
    ExtNotAllowed,
    ChosenFileGone,
    HostUnavailable,
    CloudUrlOnly,
    DownloadCancelled,
    RegisterFetchedFailed,
    PowershellLaunchFailed,
    CloudTimeout,
    PowershellWaitFailed,
    CloudFetchFailed,
    NoSnapshot,
    WriteFailed,
    ConfirmCloudFetch,
    // Kernel bridge (kernel_bridge.rs)
    MissingParam,
    MissingNumParam,
    MissingList,
    LocalFileNotRegistered,
    UploadMissing,
    InvalidParamsIn,
    InvalidModelList,
    InvalidSet,
    InvalidArgsIn,
    DxfUploadMissing,
    UnknownKernelCommand,
    // Native kernel (kernel_runtime.rs)
    ModelNotOpen,
    ReadFailed,
    SourceUnavailable,
    CacheCorrupt,
    ThreadPanicOnOpen,
    ThreadSpawnFailed,
    ThreadClosedUnexpectedly,
    ModelClosed,
    ThreadDied,
    ModelAlreadyOpen,
    PhaseCutting,
    PhaseDrawing,
    PhaseBoxes,
    PhaseBroad,
    PhaseClashes,
    NoModelForDrawing,
    DrawingGone,
    DrawingNotReady,
    MasterDxfGone,
    MasterDxfAddFailed,
    ClashModelSkipped,
    ClashSheetGone,
}

/// The message in `lang`.
pub fn tr_in(lang: Lang, msg: Msg) -> &'static str {
    use Msg::*;
    let [es, gl, en]: [&'static str; 3] = match msg {
        StartFailed => [
            "No se pudo iniciar VisorGuBIMGal.\n\n{}",
            "Non se puido iniciar VisorGuBIMGal.\n\n{}",
            "VisorGuBIMGal could not start.\n\n{}",
        ],
        AppNotFound => [
            "No se encuentra la aplicación en {}",
            "Non se atopa a aplicación en {}",
            "The application was not found in {}",
        ],
        UnknownCommand => ["Orden desconocida: {}", "Orde descoñecida: {}", "Unknown command: {}"],
        NoSourceGiven => [
            "Indica un archivo elegido antes o la URL de un documento.",
            "Indica un ficheiro escollido antes ou o URL dun documento.",
            "Give a file chosen before or the URL of a document.",
        ],
        IfcFilterName => ["Modelos IFC (*.ifc)", "Modelos IFC (*.ifc)", "IFC models (*.ifc)"],
        OpenIfcTitle => ["Abrir modelos IFC", "Abrir modelos IFC", "Open IFC models"],
        AnyFilesFilterName => ["Archivos", "Ficheiros", "Files"],
        FileNotGranted => [
            "Archivo no autorizado: elígelo primero con el selector de archivos del complemento.",
            "Ficheiro non autorizado: escólleo primeiro co selector de ficheiros do complemento.",
            "File not allowed: choose it first with the plugin's file picker.",
        ],
        ExtNotAllowed => [
            "Extensión de archivo no permitida (admitidas: {}).",
            "Extensión de ficheiro non permitida (admitidas: {}).",
            "File extension not allowed (allowed: {}).",
        ],
        ChosenFileGone => [
            "El archivo elegido ya no existe.",
            "O ficheiro escollido xa non existe.",
            "The chosen file no longer exists.",
        ],
        HostUnavailable => ["Host no disponible.", "Host non dispoñible.", "Host unavailable."],
        CloudUrlOnly => [
            "Solo se admiten documentos https válidos de OneDrive o SharePoint (Microsoft 365).",
            "Só se admiten documentos https válidos de OneDrive ou SharePoint (Microsoft 365).",
            "Only valid https documents on OneDrive or SharePoint (Microsoft 365) are supported.",
        ],
        DownloadCancelled => [
            "Descarga cancelada por el usuario.",
            "Descarga cancelada polo usuario.",
            "Download cancelled by the user.",
        ],
        RegisterFetchedFailed => [
            "No se pudo registrar el archivo obtenido.",
            "Non se puido rexistrar o ficheiro obtido.",
            "The fetched file could not be registered.",
        ],
        PowershellLaunchFailed => [
            "No se pudo lanzar PowerShell para obtener el documento: {}",
            "Non se puido iniciar PowerShell para obter o documento: {}",
            "PowerShell could not be started to fetch the document: {}",
        ],
        CloudTimeout => [
            "Tiempo de espera agotado al obtener el documento remoto.",
            "Esgotouse o tempo de espera ao obter o documento remoto.",
            "Timed out fetching the remote document.",
        ],
        PowershellWaitFailed => [
            "Error esperando a PowerShell: {}",
            "Erro agardando por PowerShell: {}",
            "Error waiting for PowerShell: {}",
        ],
        CloudFetchFailed => [
            "No se pudo obtener el libro remoto: {}",
            "Non se puido obter o libro remoto: {}",
            "The remote workbook could not be fetched: {}",
        ],
        NoSnapshot => [
            "No se recibió ninguna instantánea del documento remoto.",
            "Non se recibiu ningunha instantánea do documento remoto.",
            "No snapshot of the remote document was received.",
        ],
        WriteFailed => [
            "No se pudo escribir {}: {}",
            "Non se puido escribir {}: {}",
            "Could not write {}: {}",
        ],
        ConfirmCloudFetch => [
            "Un complemento quiere abrir este documento de Microsoft 365 con tu sesión de Excel (solo lectura, sin macros):\n\n{}\n\n¿Permitirlo?",
            "Un complemento quere abrir este documento de Microsoft 365 coa túa sesión de Excel (só lectura, sen macros):\n\n{}\n\nPermitilo?",
            "A plugin wants to open this Microsoft 365 document with your Excel session (read-only, no macros):\n\n{}\n\nAllow it?",
        ],
        MissingParam => [
            "Falta el parámetro `{}`.",
            "Falta o parámetro `{}`.",
            "Missing parameter `{}`.",
        ],
        MissingNumParam => [
            "Falta el parámetro numérico `{}`.",
            "Falta o parámetro numérico `{}`.",
            "Missing numeric parameter `{}`.",
        ],
        MissingList => ["Falta la lista `{}`.", "Falta a lista `{}`.", "Missing list `{}`."],
        LocalFileNotRegistered => [
            "El archivo local no está registrado o ya no existe.",
            "O ficheiro local non está rexistrado ou xa non existe.",
            "The local file is not registered or no longer exists.",
        ],
        UploadMissing => [
            "No se encontraron los bytes subidos del modelo.",
            "Non se atoparon os bytes subidos do modelo.",
            "The model's uploaded bytes were not found.",
        ],
        InvalidParamsIn => [
            "Parámetros inválidos en {}.",
            "Parámetros non válidos en {}.",
            "Invalid parameters in {}.",
        ],
        InvalidModelList => [
            "Lista de modelos inválida.",
            "Lista de modelos non válida.",
            "Invalid model list.",
        ],
        InvalidSet => ["{} inválido.", "{} non válido.", "Invalid {}."],
        InvalidArgsIn => [
            "Argumentos inválidos en {}: {}",
            "Argumentos non válidos en {}: {}",
            "Invalid arguments in {}: {}",
        ],
        DxfUploadMissing => [
            "Faltan los bytes del DXF subido.",
            "Faltan os bytes do DXF subido.",
            "The uploaded DXF's bytes are missing.",
        ],
        UnknownKernelCommand => [
            "Orden de kernel desconocida: {}",
            "Orde de núcleo descoñecida: {}",
            "Unknown kernel command: {}",
        ],
        ModelNotOpen => [
            "El modelo {} no está abierto.",
            "O modelo {} non está aberto.",
            "Model {} is not open.",
        ],
        ReadFailed => ["No se pudo leer {}: {}", "Non se puido ler {}: {}", "Could not read {}: {}"],
        SourceUnavailable => [
            "Fuente del modelo no disponible.",
            "Orixe do modelo non dispoñible.",
            "Model source unavailable.",
        ],
        CacheCorrupt => [
            "La caché local de geometría estaba dañada; vuelve a abrir el modelo.",
            "A caché local de xeometría estaba danada; volve abrir o modelo.",
            "The local geometry cache was damaged; open the model again.",
        ],
        ThreadPanicOnOpen => [
            "El hilo nativo del modelo sufrió un fallo interno al abrir.",
            "O fío nativo do modelo sufriu un fallo interno ao abrir.",
            "The model's native thread failed internally while opening.",
        ],
        ThreadSpawnFailed => [
            "No se pudo iniciar hilo del modelo: {}",
            "Non se puido iniciar o fío do modelo: {}",
            "Could not start the model thread: {}",
        ],
        ThreadClosedUnexpectedly => [
            "El hilo del modelo se cerró inesperadamente.",
            "O fío do modelo pechouse inesperadamente.",
            "The model thread closed unexpectedly.",
        ],
        ModelClosed => ["El modelo se ha cerrado.", "O modelo pechouse.", "The model has been closed."],
        ThreadDied => [
            "El hilo nativo del modelo se detuvo inesperadamente.",
            "O fío nativo do modelo detívose inesperadamente.",
            "The model's native thread stopped unexpectedly.",
        ],
        ModelAlreadyOpen => [
            "El modelo {} ya está abierto.",
            "O modelo {} xa está aberto.",
            "Model {} is already open.",
        ],
        PhaseCutting => ["Cortando modelos", "Cortando modelos", "Cutting models"],
        PhaseDrawing => ["Generando plano", "Xerando plano", "Generating drawing"],
        PhaseBoxes => [
            "Calculando cajas envolventes",
            "Calculando caixas envolventes",
            "Computing bounding boxes",
        ],
        PhaseBroad => ["Fase ancha (BVH)", "Fase ampla (BVH)", "Broad phase (BVH)"],
        PhaseClashes => [
            "Comprobando interferencias",
            "Comprobando interferencias",
            "Checking clashes",
        ],
        NoModelForDrawing => [
            "Ningún modelo disponible para el plano.",
            "Ningún modelo dispoñible para o plano.",
            "No model available for the drawing.",
        ],
        DrawingGone => ["El plano ya no existe.", "O plano xa non existe.", "The drawing no longer exists."],
        DrawingNotReady => [
            "El plano aún no está generado.",
            "O plano aínda non está xerado.",
            "The drawing has not been generated yet.",
        ],
        MasterDxfGone => [
            "El DXF combinado ya no existe.",
            "O DXF combinado xa non existe.",
            "The combined DXF no longer exists.",
        ],
        MasterDxfAddFailed => [
            "El plano no se pudo añadir al DXF combinado.",
            "O plano non se puido engadir ao DXF combinado.",
            "The drawing could not be added to the combined DXF.",
        ],
        ClashModelSkipped => [
            "El modelo no está disponible y se omite del análisis de interferencias.",
            "O modelo non está dispoñible e omítese da análise de interferencias.",
            "The model is not available and is left out of the clash check.",
        ],
        ClashSheetGone => [
            "El generador de planos de choques no existe.",
            "O xerador de planos de choques non existe.",
            "The clash drawing generator does not exist.",
        ],
    };
    match lang {
        Lang::Es => es,
        Lang::Gl => gl,
        Lang::En => en,
    }
}

/// The message in the current language.
pub fn tr(msg: Msg) -> &'static str {
    tr_in(lang(), msg)
}

/// The message in the current language with each `{}` replaced, in order, by `args`.
pub fn trf(msg: Msg, args: &[&dyn std::fmt::Display]) -> String {
    fill(tr(msg), args)
}

fn fill(template: &str, args: &[&dyn std::fmt::Display]) -> String {
    let mut out = String::with_capacity(template.len() + 16);
    let mut rest = template;
    let mut next = args.iter();
    while let Some(at) = rest.find("{}") {
        out.push_str(&rest[..at]);
        if let Some(arg) = next.next() {
            out.push_str(&arg.to_string());
        }
        rest = &rest[at + 2..];
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: &[Msg] = &[
        Msg::StartFailed, Msg::AppNotFound, Msg::UnknownCommand, Msg::NoSourceGiven,
        Msg::IfcFilterName, Msg::OpenIfcTitle, Msg::AnyFilesFilterName, Msg::FileNotGranted,
        Msg::ExtNotAllowed, Msg::ChosenFileGone, Msg::HostUnavailable, Msg::CloudUrlOnly,
        Msg::DownloadCancelled, Msg::RegisterFetchedFailed, Msg::PowershellLaunchFailed,
        Msg::CloudTimeout, Msg::PowershellWaitFailed, Msg::CloudFetchFailed, Msg::NoSnapshot,
        Msg::WriteFailed, Msg::ConfirmCloudFetch, Msg::MissingParam, Msg::MissingNumParam,
        Msg::MissingList, Msg::LocalFileNotRegistered, Msg::UploadMissing, Msg::InvalidParamsIn,
        Msg::InvalidModelList, Msg::InvalidSet, Msg::InvalidArgsIn, Msg::DxfUploadMissing,
        Msg::UnknownKernelCommand, Msg::ModelNotOpen, Msg::ReadFailed, Msg::SourceUnavailable,
        Msg::CacheCorrupt, Msg::ThreadPanicOnOpen, Msg::ThreadSpawnFailed,
        Msg::ThreadClosedUnexpectedly, Msg::ModelClosed, Msg::ThreadDied, Msg::ModelAlreadyOpen,
        Msg::PhaseCutting, Msg::PhaseDrawing, Msg::PhaseBoxes, Msg::PhaseBroad, Msg::PhaseClashes,
        Msg::NoModelForDrawing, Msg::DrawingGone, Msg::DrawingNotReady, Msg::MasterDxfGone,
        Msg::MasterDxfAddFailed, Msg::ClashModelSkipped, Msg::ClashSheetGone,
    ];

    #[test]
    fn every_message_has_three_translations_with_the_same_placeholders() {
        for &msg in ALL {
            let es = tr_in(Lang::Es, msg);
            for lang in [Lang::Gl, Lang::En] {
                let other = tr_in(lang, msg);
                assert!(!other.is_empty(), "{msg:?} {lang:?} is empty");
                assert_eq!(
                    es.matches("{}").count(),
                    other.matches("{}").count(),
                    "{msg:?} {lang:?} placeholders differ from es"
                );
            }
        }
        // Galician and English differ from Spanish where the words do.
        assert_ne!(tr_in(Lang::En, Msg::ModelClosed), tr_in(Lang::Es, Msg::ModelClosed));
        assert_ne!(tr_in(Lang::Gl, Msg::ModelClosed), tr_in(Lang::Es, Msg::ModelClosed));
    }

    #[test]
    fn fills_placeholders_in_order() {
        assert_eq!(
            fill(tr_in(Lang::En, Msg::WriteFailed), &[&"C:\\x.csv", &"denied"]),
            "Could not write C:\\x.csv: denied"
        );
        assert_eq!(fill("a {} b", &[]), "a  b");
        assert_eq!(Lang::from_tag(" EN "), Some(Lang::En));
        assert_eq!(Lang::from_tag("fr"), None);
    }
}
