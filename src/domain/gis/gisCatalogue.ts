import type { BaseMap, ImageSource, Overlay, Ring, TerrainSource } from './gisLayers';

/**
 * Open data that answers a browser directly, without a key: docs/19. Every host must also be in
 * `desktop/content-security-policy.txt`. National layers go before the worldwide ones: the first
 * that covers the model is the default. Overlays are drawn in this order.
 */

const box = (west: number, south: number, east: number, north: number): Ring => [
  [west, south],
  [east, south],
  [east, north],
  [west, north]
];

/** Rough outlines, a little beyond the border: near one, the layers of both sides are offered. */
const SPAIN: Ring[] = [
  [
    [-9.6, 44], [-1.7, 43.6], [-1.2, 43.1], [0.7, 42.95], [1.8, 42.55], [3.5, 42.55], [4.6, 40.3], [4.6, 38.4],
    [0.5, 38.4], [-2, 36.4], [-5.3, 35.8], [-7.5, 36.8], [-7.6, 37.55], [-7.1, 38.15], [-7.45, 38.45],
    [-7.15, 39.05], [-7.65, 39.6], [-7.1, 39.8], [-6.95, 41], [-6.35, 41.35], [-6.7, 41.7], [-7.3, 41.75],
    [-8.2, 41.75], [-8.3, 41.95], [-9, 41.75], [-9.6, 41.8]
  ],
  box(-18.3, 27.5, -13.3, 29.5),
  box(-5.4, 35.1, -2.8, 35.95)
];
const PORTUGAL: Ring[] = [
  [
    [-9.6, 42], [-8.9, 41.9], [-8.6, 42.1], [-8.1, 42.15], [-8, 41.9], [-6.5, 42], [-6.15, 41.6], [-6.75, 41],
    [-6.75, 40.2], [-6.95, 39.65], [-7.4, 39.6], [-7.2, 39.4], [-6.9, 39], [-7.2, 38.45], [-6.9, 38.15],
    [-7.4, 37.5], [-7.35, 36.9], [-9.1, 36.9], [-9.6, 38.7]
  ]
];
const FRANCE: Ring[] = [
  [
    [-5.3, 48.8], [-1.85, 43.35], [-1.3, 42.95], [0.7, 42.6], [1.5, 42.4], [3.3, 42.4], [6.5, 42.9], [7.6, 43.75],
    [7.2, 45.4], [6.9, 46.3], [7.7, 47.5], [8.3, 49], [5.9, 49.6], [4.2, 50.1], [2.5, 51.15], [1.5, 50.9], [-2, 49.8]
  ],
  box(8.5, 41.3, 9.6, 43.1)
];
const NETHERLANDS = [box(3.3, 50.75, 7.25, 53.6)];
const BELGIUM = [box(2.5, 49.49, 6.41, 51.51)];
const SWITZERLAND = [box(5.95, 45.8, 10.5, 47.81)];
const AUSTRIA = [box(9.5, 46.35, 17.2, 49.05)];
const CZECHIA = [box(12.1, 48.55, 18.9, 51.06)];
const POLAND = [box(14.1, 49, 24.2, 54.9)];
const ESTONIA = [box(21.7, 57.5, 28.3, 59.8)];
const NORWAY = [box(4, 57.9, 12.6, 64), box(9, 64, 31.5, 71.3)];
const FINLAND = [box(20.5, 59.7, 31.6, 70.1)];
const GERMANY = [box(5.86, 47.27, 15.05, 55.06)];
const NRW = [box(5.86, 50.32, 9.47, 52.53)];
const GREAT_BRITAIN = [box(-8.7, 49.8, 1.8, 60.9)];
const ENGLAND = [box(-6.4, 49.8, 1.8, 55.85)];
const USA = [box(-125, 24.4, -66.9, 49.4), box(-170, 51, -129.9, 71.5), box(-160.3, 18.9, -154.8, 22.3)];
const JAPAN = [box(122.9, 24, 146, 45.6)];
const NSW = [box(140.9, -37.6, 153.7, -28.1)];

const CC_BY = 'https://creativecommons.org/licenses/by/4.0/';
const ETALAB = 'https://www.etalab.gouv.fr/licence-ouverte-open-licence/';
const DL_DE_BY = 'https://www.govdata.de/dl-de/by-2-0';
const DL_DE_ZERO = 'https://www.govdata.de/dl-de/zero-2-0';
const OGL = 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/';
const SWISSTOPO = 'https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices';
const GSI = 'https://www.gsi.go.jp/ENGLISH/page_e30286.html';
const USGS = 'https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits';

const mercator = (url: string, maxZoom: number): ImageSource => ({ kind: 'mercator', url, maxZoom });
const wms = (url: string, layers: string, maxZoom?: number): ImageSource => ({
  kind: 'wms',
  url,
  layers,
  format: 'image/png',
  maxZoom
});
const photoWms = (url: string, layers: string): ImageSource => ({ kind: 'wms', url, layers, format: 'image/jpeg' });
const ign = (service: string, layer: string, maxZoom: number): ImageSource => ({
  kind: 'geodetic',
  url: `https://www.ign.es/wmts/${service}?SERVICE=WMTS&VERSION=1.0.0&REQUEST=GetTile&LAYER=${layer}&STYLE=default&TILEMATRIXSET=EPSG:4326&TILEMATRIX=EPSG:4326:{z}&TILEROW={y}&TILECOL={x}&FORMAT=image/jpeg`,
  maxZoom
});
const geopf = (layer: string, format: string, maxZoom: number): ImageSource =>
  mercator(
    `https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layer}&STYLE=normal&FORMAT=image/${format}&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}`,
    maxZoom
  );
const swiss = (layers: string): ImageSource => wms('https://wms.geo.admin.ch/', layers);
const miteco = (layers: string, topic = 'agua'): ImageSource =>
  wms(`https://gis.miteco.gob.es/geoserver/${topic}/wms`, layers);

export const TERRAINS: readonly TerrainSource[] = [
  {
    id: 'es-ign-mdt',
    name: 'MDT IGN',
    country: 'ES',
    area: SPAIN,
    url: 'https://qm-mdt.idee.es/1.0.0/terrain/{z}/{x}/{y}.terrain?v=1.1.0',
    maxZoom: 16,
    credit: 'Modelo Digital del Terreno, CC BY 4.0 scne.es (IGN)',
    terms: CC_BY
  },
  {
    id: 'world-reearth',
    name: 'Re:Earth Terrain',
    url: 'https://terrain.reearth.land/cesium-mesh/elevation/{z}/{x}/{y}.terrain',
    maxZoom: 14,
    credit: 'Re:Earth Terrain, © Mapterhorn, EGM2008 (NGA)',
    terms: 'https://mapterhorn.com/attribution'
  }
];

export const BASE_MAPS: readonly BaseMap[] = [
  { id: 'es-pnoa', name: 'PNOA', country: 'ES', area: SPAIN, source: ign('pnoa-ma', 'OI.OrthoimageCoverage', 19), credit: 'Ortofoto PNOA, CC BY 4.0 scne.es (IGN)', terms: CC_BY },
  { id: 'es-callejero', name: 'IGN Base', country: 'ES', area: SPAIN, source: ign('ign-base', 'IGNBaseTodo', 18), credit: 'Mapa base, CC BY 4.0 scne.es (IGN)', terms: CC_BY },
  { id: 'es-mtn', name: 'MTN', country: 'ES', area: SPAIN, source: ign('mapa-raster', 'MTN', 17), credit: 'Mapa Topográfico Nacional, CC BY 4.0 ign.es', terms: CC_BY },
  { id: 'pt-ortos', name: 'Ortos 2025 DGT', country: 'PT', area: PORTUGAL, source: photoWms('https://cartografia.dgterritorio.gov.pt/wms/ortos2025', 'Ortos2025-RGB'), credit: 'Ortofotos 2025, © Direção-Geral do Território', terms: CC_BY },
  { id: 'fr-ortho', name: 'BD ORTHO', country: 'FR', area: FRANCE, source: geopf('ORTHOIMAGERY.ORTHOPHOTOS', 'jpeg', 19), credit: '© IGN – Géoplateforme', terms: ETALAB },
  { id: 'fr-plan', name: 'Plan IGN', country: 'FR', area: FRANCE, source: geopf('GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2', 'png', 19), credit: '© IGN – Géoplateforme', terms: ETALAB },
  { id: 'nl-luchtfoto', name: 'Luchtfoto PDOK', country: 'NL', area: NETHERLANDS, source: mercator('https://service.pdok.nl/hwh/luchtfotorgb/wmts/v1_0/Actueel_orthoHR/EPSG:3857/{z}/{x}/{y}.jpeg', 19), credit: '© Beeldmateriaal.nl', terms: CC_BY },
  { id: 'be-vlaanderen', name: 'Orthofoto Vlaanderen', country: 'BE', area: [box(2.5, 50.68, 5.95, 51.51)], source: mercator('https://geo.api.vlaanderen.be/OMWRGBMRVL/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=omwrgbmrvl&STYLE=&FORMAT=image/png&tileMatrixSet=GoogleMapsVL&tileMatrix={z}&tileRow={y}&tileCol={x}', 20), credit: '© Digitaal Vlaanderen', terms: 'https://www.vlaanderen.be/digitaal-vlaanderen/onze-diensten-en-platformen/open-data/voorwaarden-voor-het-hergebruik-van-overheidsinformatie/modellicentie-gratis-hergebruik' },
  { id: 'be-wallonie', name: 'Orthophoto Wallonie', country: 'BE', area: [box(2.84, 49.49, 6.41, 50.82)], source: photoWms('https://geoservices.wallonie.be/arcgis/services/IMAGERIE/ORTHO_LAST/MapServer/WmsServer', '0'), credit: '© Service public de Wallonie', terms: 'https://geoportail.wallonie.be/' },
  { id: 'ch-swissimage', name: 'SWISSIMAGE', country: 'CH', area: SWITZERLAND, source: mercator('https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg', 20), credit: '© swisstopo', terms: SWISSTOPO },
  { id: 'at-ortho', name: 'basemap.at', country: 'AT', area: AUSTRIA, source: mercator('https://mapsneu.wien.gv.at/basemap/bmaporthofoto30cm/normal/google3857/{z}/{y}/{x}.jpeg', 19), credit: '© basemap.at', terms: CC_BY },
  { id: 'de-nrw', name: 'DOP Nordrhein-Westfalen', country: 'DE', area: NRW, source: photoWms('https://www.wms.nrw.de/geobasis/wms_nw_dop', 'nw_dop_rgb'), credit: 'Geobasis NRW', terms: DL_DE_ZERO },
  { id: 'de-bayern', name: 'DOP40 Bayern', country: 'DE', area: [box(8.97, 47.27, 13.84, 50.57)], source: photoWms('https://geoservices.bayern.de/od/wms/dop/v1/dop40', 'by_dop40c'), credit: '© Bayerische Vermessungsverwaltung', terms: CC_BY },
  { id: 'de-brandenburg', name: 'DOP20 Berlin/Brandenburg', country: 'DE', area: [box(11.26, 51.36, 14.77, 53.56)], source: photoWms('https://isk.geobasis-bb.de/mapproxy/dop20c/service/wms', 'bebb_dop20c'), credit: '© GeoBasis-DE/LGB; © Geoportal Berlin', terms: DL_DE_BY },
  { id: 'cz-ortofoto', name: 'Ortofoto ČÚZK', country: 'CZ', area: CZECHIA, source: photoWms('https://ags.cuzk.gov.cz/arcgis1/services/ORTOFOTO/MapServer/WMSServer', '0'), credit: '© ČÚZK', terms: CC_BY },
  { id: 'pl-orto', name: 'Ortofotomapa GUGiK', country: 'PL', area: POLAND, source: photoWms('https://mapy.geoportal.gov.pl/wss/service/PZGIK/ORTO/WMS/StandardResolution', 'Raster'), credit: '© GUGiK, geoportal.gov.pl', terms: 'https://www.geoportal.gov.pl/' },
  { id: 'ee-orto', name: 'Ortofoto Maa-amet', country: 'EE', area: ESTONIA, source: photoWms('https://kaart.maaamet.ee/wms/alus-geo', 'of10000'), credit: '© Maa-amet', terms: 'https://geoportaal.maaamet.ee/eng/Spatial-Data/Orthophotos-p309.html' },
  { id: 'us-imagery', name: 'USGS Imagery', country: 'US', area: USA, source: mercator('https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}', 16), credit: 'USGS The National Map', terms: USGS },
  { id: 'us-topo', name: 'USGS Topo', country: 'US', area: USA, source: mercator('https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}', 16), credit: 'USGS The National Map', terms: USGS },
  { id: 'jp-photo', name: 'GSI 写真', country: 'JP', area: JAPAN, source: mercator('https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg', 18), credit: '国土地理院 (GSI)', terms: GSI },
  { id: 'jp-map', name: 'GSI 標準地図', country: 'JP', area: JAPAN, source: mercator('https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png', 18), credit: '国土地理院 (GSI)', terms: GSI },
  { id: 'au-nsw', name: 'NSW Imagery', country: 'AU', area: NSW, source: mercator('https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_Imagery/MapServer/tile/{z}/{y}/{x}', 20), credit: '© Spatial Services NSW', terms: CC_BY },
  { id: 'ar-argenmap', name: 'Argenmap', country: 'AR', area: [box(-73.6, -55.1, -53.6, -21.7)], source: mercator('https://wms.ign.gob.ar/geoserver/gwc/service/tms/1.0.0/capabaseargenmap@EPSG%3A3857@png/{z}/{x}/{-y}.png', 18), credit: '© Instituto Geográfico Nacional (Argentina), © OpenStreetMap', terms: 'https://www.ign.gob.ar/AreaServicios/Argenmap/Introduccion' },
  // The 2016 mosaic: the later ones are not for commercial use.
  { id: 'world-sentinel2', name: 'Sentinel-2 cloudless (10 m)', source: mercator('https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless_3857/default/GoogleMapsCompatible/{z}/{y}/{x}.jpg', 15), credit: 'Sentinel-2 cloudless, s2maps.eu, EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 & 2017)', terms: CC_BY },
  { id: 'world-osm', name: 'OpenStreetMap', source: mercator('https://tile.openstreetmap.org/{z}/{x}/{y}.png', 19), credit: '© OpenStreetMap contributors', terms: 'https://www.openstreetmap.org/copyright' },
  { id: 'world-opentopomap', name: 'OpenTopoMap', source: mercator('https://a.tile.opentopomap.org/{z}/{x}/{y}.png', 17), credit: '© OpenStreetMap contributors, SRTM; © OpenTopoMap (CC-BY-SA)', terms: 'https://creativecommons.org/licenses/by-sa/3.0/' }
];

const GEOLOGY: readonly Omit<Overlay, 'theme' | 'minZoom'>[] = [
  { id: 'fr-geologie-50', name: 'BRGM 1:50 000', country: 'FR', area: FRANCE, source: wms('https://geoservices.brgm.fr/geologie', 'SCAN_D_GEOL50', 15), credit: '© BRGM', terms: ETALAB },
  { id: 'gb-bedrock-50', name: 'BGS Bedrock 1:50 000', country: 'GB', area: GREAT_BRITAIN, source: wms('https://map.bgs.ac.uk/arcgis/services/BGS_Detailed_Geology/MapServer/WMSServer', 'BGS.50k.Bedrock'), credit: 'Contains British Geological Survey materials © UKRI', terms: OGL },
  { id: 'de-guek250', name: 'BGR GÜK250', country: 'DE', area: GERMANY, source: wms('https://services.bgr.de/wms/geologie/guek250/', '4', 13), credit: 'GÜK250, © BGR Hannover', terms: 'https://www.bgr.bund.de/AGB_en' },
  { id: 'ch-geocover', name: 'GeoCover', country: 'CH', area: SWITZERLAND, source: swiss('ch.swisstopo.geologie-geocover'), credit: '© swisstopo', terms: SWISSTOPO },
  { id: 'no-berggrunn', name: 'NGU Berggrunn', country: 'NO', area: NORWAY, source: wms('https://geo.ngu.no/mapserver/BerggrunnWMS3', 'Berggrunn_nasjonal'), credit: '© Norges geologiske undersøkelse', terms: 'https://data.norge.no/nlod/en/2.0' },
  { id: 'jp-seamless', name: 'GSJ シームレス地質図', country: 'JP', area: JAPAN, source: mercator('https://gbank.gsj.jp/seamless/v2/api/1.3/tiles/{z}/{y}/{x}.png', 13), credit: '産総研地質調査総合センター (GSJ, AIST)', terms: 'https://www.gsj.jp/en/license/index.html' },
  { id: 'world-macrostrat', name: 'Macrostrat', source: mercator('https://tiles.macrostrat.org/carto/{z}/{x}/{y}.png', 14), credit: 'Macrostrat and the publishers of each map', terms: CC_BY }
];

const FLOOD: readonly Omit<Overlay, 'theme' | 'minZoom'>[] = [
  { id: 'es-snczi-500', name: 'SNCZI T = 500', country: 'ES', area: SPAIN, source: miteco('Zi_laminas_q500'), credit: 'SNCZI, © Ministerio para la Transición Ecológica y el Reto Demográfico', terms: CC_BY },
  { id: 'es-snczi-100', name: 'SNCZI T = 100', country: 'ES', area: SPAIN, source: miteco('Zi_laminas_q100'), credit: 'SNCZI, © Ministerio para la Transición Ecológica y el Reto Demográfico', terms: CC_BY },
  { id: 'es-snczi-50', name: 'SNCZI T = 50', country: 'ES', area: SPAIN, source: miteco('Zi_laminas_q50'), credit: 'SNCZI, © Ministerio para la Transición Ecológica y el Reto Demográfico', terms: CC_BY },
  { id: 'es-snczi-10', name: 'SNCZI T = 10', country: 'ES', area: SPAIN, source: miteco('Zi_laminas_q10'), credit: 'SNCZI, © Ministerio para la Transición Ecológica y el Reto Demográfico', terms: CC_BY },
  { id: 'es-zfp', name: 'SNCZI Zona de flujo preferente', country: 'ES', area: SPAIN, source: miteco('ZI_Laminas_ZFP'), credit: 'SNCZI, © Ministerio para la Transición Ecológica y el Reto Demográfico', terms: CC_BY },
  { id: 'fr-tri', name: 'Géorisques TRI (aléa moyen)', country: 'FR', area: FRANCE, source: wms('https://www.georisques.gouv.fr/services', 'ALEA_SYNT_01_02MOY_FXX'), credit: '© Géorisques (BRGM, MTE)', terms: ETALAB },
  { id: 'gb-flood-zones', name: 'Flood Zones 2 & 3', country: 'GB', area: ENGLAND, source: wms('https://environment.data.gov.uk/spatialdata/flood-map-for-planning-flood-zones/wms', 'Flood_Zones_2_3_Rivers_and_Sea'), credit: '© Environment Agency', terms: OGL },
  { id: 'nl-flood', name: 'Risicogebieden overstroming', country: 'NL', area: NETHERLANDS, source: wms('https://service.pdok.nl/rws/overstromingen-risicogebied/wms/v1_0', 'NZ.RiskZone'), credit: 'Rijkswaterstaat', terms: 'https://creativecommons.org/publicdomain/zero/1.0/' },
  { id: 'ch-aquaprotect', name: 'Aquaprotect T = 100', country: 'CH', area: SWITZERLAND, source: swiss('ch.bafu.aquaprotect_100'), credit: '© BAFU', terms: SWISSTOPO },
  { id: 'jp-flood', name: '洪水浸水想定区域', country: 'JP', area: JAPAN, source: mercator('https://disaportaldata.gsi.go.jp/raster/01_flood_l2_shinsuishin_data/{z}/{x}/{y}.png', 17), credit: 'ハザードマップポータルサイト', terms: 'https://disaportal.gsi.go.jp/hazardmapportal/hazardmap/copyright/copyright.html' },
  { id: 'world-glofas', name: 'GloFAS T = 100 (1 km)', source: wms('https://ows.globalfloods.eu/glofas-ows/ows.py', 'FloodHazard100y', 11), credit: 'Copernicus Emergency Management Service, GloFAS', terms: 'https://global-flood.emergency.copernicus.eu/general-information/terms-of-service/' }
];

const TERRITORY: readonly Omit<Overlay, 'theme' | 'minZoom'>[] = [
  { id: 'world-osm-overlay', name: 'OSM Overlay', source: wms('https://ows.terrestris.de/osm/service', 'OSM-Overlay-WMS'), credit: '© OpenStreetMap contributors; terrestris GmbH & Co. KG', terms: 'https://www.openstreetmap.org/copyright' },
  { id: 'es-siose', name: 'Ocupación del suelo', country: 'ES', area: SPAIN, source: wms('https://servicios.idee.es/wms-inspire/ocupacion-suelo', 'LC.LandCoverSurfaces'), credit: 'Ocupación de suelo, CC BY 4.0 scne.es', terms: CC_BY },
  { id: 'es-sismica', name: 'Peligrosidad sísmica 2015 (PGA 475)', country: 'ES', area: SPAIN, source: wms('https://www.ign.es/wms-inspire/geofisica', 'HazardArea2015.PGA475_p'), credit: 'Información sísmica, CC BY 4.0 ign.es', terms: CC_BY },
  { id: 'es-dph', name: 'Dominio público hidráulico (estimado)', country: 'ES', area: SPAIN, source: miteco('DPH_Estimado'), credit: '© Ministerio para la Transición Ecológica y el Reto Demográfico', terms: CC_BY },
  { id: 'es-dpmt', name: 'Dominio público marítimo-terrestre', country: 'ES', area: SPAIN, source: miteco('dominio_publico_maritimo_terrestre,Servidumbre_Proteccion', 'costas'), credit: '© Ministerio para la Transición Ecológica y el Reto Demográfico', terms: CC_BY }
];

const CADASTRE: readonly Omit<Overlay, 'theme' | 'minZoom'>[] = [
  // Its terms forbid tiled requests.
  { id: 'es-catastro', name: 'Catastro', country: 'ES', area: SPAIN, source: { kind: 'wms', url: 'https://ovc.catastro.meh.es/Cartografia/WMS/ServidorWMS.aspx', layers: 'Catastro', format: 'image/png', single: true }, credit: '© Dirección General del Catastro', terms: 'https://www.catastro.hacienda.gob.es/webinspire/index.html' },
  { id: 'fr-cadastre', name: 'Parcellaire Express', country: 'FR', area: FRANCE, source: geopf('CADASTRALPARCELS.PARCELLAIRE_EXPRESS', 'png', 19), credit: '© IGN – Géoplateforme, DGFiP', terms: ETALAB },
  { id: 'nl-kadaster', name: 'Kadastrale kaart', country: 'NL', area: NETHERLANDS, source: wms('https://service.pdok.nl/kadaster/kadastralekaart/wms/v5_0', 'Kadastralekaart'), credit: '© Kadaster', terms: CC_BY },
  { id: 'be-cadastre', name: 'CadGIS', country: 'BE', area: BELGIUM, source: wms('https://ccff02.minfin.fgov.be/geoservices/arcgis/services/INSPIRE/CP/MapServer/WMSServer', '0'), credit: '© SPF Finances / FOD Financiën', terms: 'https://finances.belgium.be/sites/default/files/Licence_plan_opendata_FR.PDF' },
  { id: 'ch-av', name: 'Amtliche Vermessung', country: 'CH', area: SWITZERLAND, source: swiss('ch.swisstopo-vd.amtliche-vermessung'), credit: '© swisstopo, cantons', terms: SWISSTOPO },
  { id: 'at-kataster', name: 'Kataster BEV', country: 'AT', area: AUSTRIA, source: wms('https://data.bev.gv.at/geoserver/BEVdataKAT/wms', 'DKM_GST'), credit: '© BEV', terms: CC_BY },
  { id: 'de-nrw-alkis', name: 'ALKIS Nordrhein-Westfalen', country: 'DE', area: NRW, source: wms('https://www.wms.nrw.de/geobasis/wms_nw_alkis', 'adv_alkis_flurstuecke,adv_alkis_gebaeude'), credit: 'Geobasis NRW', terms: DL_DE_ZERO },
  { id: 'de-sachsen', name: 'Flurstücke Sachsen', country: 'DE', area: [box(11.87, 50.17, 15.05, 51.69)], source: wms('https://geodienste.sachsen.de/wms_geosn_flurstuecke/guest', 'Flurstueck'), credit: '© GeoSN', terms: DL_DE_BY },
  { id: 'cz-katastr', name: 'Katastr nemovitostí', country: 'CZ', area: CZECHIA, source: wms('https://services.cuzk.cz/wms/local-km-wms.asp', 'KN'), credit: '© ČÚZK', terms: CC_BY },
  { id: 'no-matrikkel', name: 'Matrikkelen', country: 'NO', area: NORWAY, source: wms('https://wms.geonorge.no/skwms1/wms.matrikkel', 'matrikkel_WMS'), credit: '© Kartverket', terms: 'https://www.kartverket.no/api-og-data/vilkar-for-bruk' },
  { id: 'fi-kiinteisto', name: 'Kiinteistöjaotus', country: 'FI', area: FINLAND, source: wms('https://inspire-wms.maanmittauslaitos.fi/inspire-wms/CP/ows', 'CP.CadastralParcel,CP.CadastralBoundary'), credit: '© Maanmittauslaitos', terms: CC_BY },
];

export const OVERLAYS: readonly Overlay[] = [
  ...GEOLOGY.map((layer): Overlay => ({ ...layer, theme: 'geology', minZoom: 10 })),
  ...TERRITORY.map((layer): Overlay => ({ ...layer, theme: 'territory', minZoom: 12 })),
  ...FLOOD.map((layer): Overlay => ({ ...layer, theme: 'flood', minZoom: 11 })),
  ...CADASTRE.map((layer): Overlay => ({ ...layer, theme: 'cadastre', minZoom: 15 }))
];
