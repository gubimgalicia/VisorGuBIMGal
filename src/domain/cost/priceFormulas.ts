import type { Material } from './revisionData';

/**
 * The official formulas for the works of the administrations of Spain: Real Decreto 1359/2011, annex II, chapters 1 to 8
 * (BOE-A-2011-16749). With their names as they were published, and how much of the price each material is. The rest of
 * the unit does not change. Those of chapter 9 are for what is made for the army, and not for works.
 */
const ROWS: ReadonlyArray<readonly [code: string, name: string, weights: string]> = [
  ['111', 'Estructuras de hormigón armado y pretensado', 'A0.01 B0.05 C0.12 E0.09 F0.01 M0.01 P0.03 Q0.01 R0.08 S0.23 T0.01'],
  ['121', 'Iluminación de carreteras', 'A0.03 C0.04 E0.06 F0.09 P0.03 R0.03 S0.18 T0.02 U0.22'],
  ['131', 'Instalaciones en túneles', 'B0.01 C0.04 E0.02 F0.03 P0.03 Q0.01 R0.02 S0.3 T0.25 U0.05'],
  ['141', 'Construcción de carreteras con firmes de mezclas bituminosas', 'A0.01 B0.05 C0.09 E0.11 M0.01 O0.01 P0.02 Q0.01 R0.12 S0.17 U0.01'],
  ['151', 'Rehabilitación de firmes con mezclas bituminosas con preponderancia media de materiales bituminosos (sin incluir barreras y señalización)', 'B0.33 C0.05 E0.14 F0.01 P0.01 Q0.01 R0.15 S0.01'],
  ['152', 'Rehabilitación de firmes con mezclas bituminosas con preponderancia alta de materiales bituminosos (sin incluir barreras y señalización)', 'B0.4 C0.07 E0.14 Q0.01 R0.14'],
  ['153', 'Rehabilitación de firmes con mezclas bituminosas con preponderancia muy alta de materiales bituminosos (sin incluir barreras y señalización)', 'B0.48 C0.07 E0.09 P0.01 R0.15'],
  ['154', 'Rehabilitación de firmes con mezclas bituminosas con preponderancia media de materiales bituminosos (incluyendo barreras y señalización)', 'B0.24 C0.07 E0.12 F0.01 P0.03 Q0.02 R0.12 S0.14 U0.01'],
  ['155', 'Rehabilitación de firmes con mezclas bituminosas con preponderancia alta de materiales bituminosos (incluyendo barreras y señalización)', 'B0.34 C0.04 E0.13 Q0.02 R0.15 S0.02'],
  ['156', 'Rehabilitación de firmes con mezclas bituminosas con preponderancia muy alta de materiales bituminosos (incluyendo barreras y señalización)', 'B0.41 C0.06 E0.09 P0.01 Q0.02 R0.13 S0.03 V0.01'],
  ['161', 'Señalización horizontal de carreteras', 'E0.14 Q0.33 S0.01 V0.08'],
  ['171', 'Señalización vertical y balizamiento', 'A0.04 C0.02 E0.02 P0.12 R0.01 S0.5'],
  ['172', 'Barreras metálicas de seguridad', 'C0.02 E0.03 P0.02 R0.01 S0.73'],
  ['181', 'Túneles ejecutados con tuneladora', 'B0.01 C0.08 E0.16 P0.02 Q0.02 R0.07 S0.12 T0.02 U0.01'],
  ['211', 'Electrificación ferroviaria, línea aérea de contacto y sistemas asociados', 'A0.07 C0.01 E0.02 F0.01 L0.01 R0.01 S0.31 T0.04 U0.27'],
  ['221', 'Estaciones de ferrocarril (incluye instalaciones) con estructura metálica', 'A0.02 B0.01 C0.06 E0.06 F0.02 L0.02 P0.02 Q0.02 R0.04 S0.25 T0.19 U0.01 V0.04'],
  ['222', 'Estaciones de ferrocarril (incluye instalaciones) con estructura mixta', 'A0.07 B0.01 C0.05 E0.04 F0.01 L0.01 P0.04 R0.15 S0.18 T0.04 U0.05 V0.02'],
  ['231', 'Montaje de vía sobre balasto sin aportación de materiales por el contratista', 'B0.02 C0.01 E0.2 R0.04 S0.04'],
  ['232', 'Montaje de vía sobre balasto con aportación de materiales por el contratista', 'C0.08 E0.06 P0.01 R0.23 S0.45'],
  ['233', 'Montaje de vía en placa sin aportación de materiales por el contratista', 'B0.06 C0.23 E0.02 P0.03 R0.11 S0.15 U0.01'],
  ['234', 'Montaje de vía en placa con aportación de materiales por el contratista', 'B0.04 C0.22 E0.01 P0.02 R0.11 S0.34'],
  ['235', 'Bases de montaje de vía', 'A0.02 C0.05 E0.08 F0.01 M0.01 P0.02 R0.15 S0.25 T0.02 U0.08'],
  ['241', 'Plataformas ferroviarias con túneles y viaductos', 'A0.01 C0.1 E0.12 M0.01 P0.02 Q0.01 R0.09 S0.23 X0.01'],
  ['242', 'Plataformas ferroviarias con preponderancia de estructuras de hormigón armado', 'B0.01 C0.09 E0.1 M0.01 P0.02 R0.05 S0.3'],
  ['243', 'Plataformas ferroviarias con preponderancia de estructuras de hormigón pretensado', 'B0.01 C0.11 E0.1 M0.01 P0.02 R0.1 S0.28'],
  ['244', 'Plataformas ferroviarias con preponderancia de túneles', 'C0.11 E0.11 M0.01 P0.03 Q0.01 R0.06 S0.17 X0.03'],
  ['245', 'Plataformas ferroviarias sin elementos singulares', 'B0.01 C0.11 E0.15 M0.01 P0.02 R0.22 S0.13 X0.01'],
  ['246', 'Plataforma y vía', 'B0.01 C0.08 E0.08 M0.01 O0.01 P0.02 R0.18 S0.28 T0.01'],
  ['251', 'Señalización y telecomunicaciones', 'A0.03 C0.02 E0.02 P0.01 R0.01 S0.08 T0.35 U0.14'],
  ['261', 'Subestaciones eléctricas con equipamiento', 'A0.01 C0.02 E0.04 P0.01 R0.02 S0.07 T0.27 U0.31'],
  ['262', 'Subestaciones eléctricas sin equipamiento', 'C0.03 E0.06 F0.01 P0.01 R0.03 S0.11 T0.22 U0.16'],
  ['263', 'Electrificación ferroviaria: telemando de energía (media distancia)', 'S0.03 T0.51 U0.22'],
  ['264', 'Electrificación ferroviaria: telemando de energía (gran distancia)', 'P0.01 S0.06 T0.31 U0.06'],
  ['271', 'Telecomunicaciones móviles (obra civil)', 'A0.04 C0.04 E0.03 P0.01 R0.02 S0.22 T0.31 U0.01'],
  ['272', 'Telecomunicaciones móviles (instalaciones)', 'T0.24'],
  ['273', 'Telecomunicaciones fijas y protección civil', 'A0.01 C0.01 E0.02 P0.01 R0.01 S0.06 T0.57 U0.01'],
  ['281', 'Instalaciones de control de tráfico: seguridad y comunicaciones', 'A0.04 C0.03 E0.02 F0.01 P0.02 R0.02 S0.1 T0.44 U0.07'],
  ['282', 'Instalaciones de control de tráfico: afecciones', 'A0.02 C0.02 E0.01 P0.03 R0.01 S0.04 T0.36 U0.21'],
  ['311', 'Diques en talud con manto de protección con predominio de escollera', 'C0.04 E0.16 P0.02 R0.29 S0.06'],
  ['312', 'Diques en talud con manto de protección con predominio de bloques de hormigón', 'C0.21 E0.13 R0.37 S0.01'],
  ['321', 'Diques verticales', 'C0.19 E0.07 R0.3 S0.15'],
  ['331', 'Dragados en roca', 'E0.21'],
  ['332', 'Dragados excepto en roca', 'E0.12'],
  ['341', 'Obras de edificación en ambientes marinos con predominio de elementos siderúrgicos', 'A0.03 B0.01 C0.05 E0.02 F0.02 L0.01 M0.03 P0.02 Q0.01 R0.05 S0.26 T0.05 U0.02 V0.1'],
  ['351', 'Explanadas y rellenos portuarios sin consolidar, con fuente de suministro externa', 'E0.34 P0.07 R0.24'],
  ['352', 'Explanadas y rellenos portuarios sin consolidar, sin fuente de suministro externa', 'E0.33 X0.23'],
  ['361', 'Muelles de gravedad', 'C0.08 E0.13 P0.01 R0.27 S0.12'],
  ['362', 'Muelles de pilotes', 'B0.01 C0.06 E0.12 P0.01 R0.1 S0.19'],
  ['363', 'Muelles de tablestacas', 'C0.03 E0.1 P0.03 Q0.03 R0.03 S0.45'],
  ['371', 'Pavimentos de hormigón sin armar', 'C0.18 E0.15 F0.01 M0.01 P0.01 Q0.02 R0.2 S0.07 T0.01 U0.01'],
  ['381', 'Urbanización y viales en entornos portuarios', 'B0.04 C0.11 E0.08 F0.01 L0.01 M0.01 O0.01 P0.05 R0.1 S0.16 T0.01 U0.02'],
  ['382', 'Urbanización y viales en entornos urbanos', 'B0.03 C0.12 E0.02 F0.08 M0.09 O0.03 P0.03 R0.14 S0.12 T0.01 U0.01'],
  ['411', 'Centrales eléctricas', 'A0.07 C0.03 E0.01 F0.01 P0.01 R0.02 S0.13 T0.45 U0.11'],
  ['421', 'Pistas de vuelos y calles de rodadura en terreno ondulado', 'A0.01 B0.07 C0.09 E0.23 F0.03 O0.02 P0.01 R0.07 S0.06 T0.02 U0.01'],
  ['422', 'Pistas de vuelos y calles de rodadura en terreno llano', 'B0.03 C0.03 E0.27 F0.01 P0.05 Q0.01 R0.22 S0.04 U0.01'],
  ['431', 'Plataformas de estacionamiento de aeronaves', 'B0.07 C0.13 E0.13 P0.01 Q0.02 R0.1 S0.07 T0.03 U0.02'],
  ['441', 'Recrecido de pistas de vuelos y calles de rodadura', 'B0.15 C0.03 E0.16 O0.01 P0.03 Q0.07 R0.07 S0.03 T0.02 U0.01'],
  ['451', 'Terminales de aeropuertos', 'A0.08 B0.01 C0.07 E0.02 F0.01 M0.01 P0.03 Q0.01 R0.06 S0.26 T0.06 U0.04 V0.02'],
  ['461', 'Torres de control en ambiente normal', 'A0.02 C0.05 E0.02 F0.03 L0.02 M0.02 O0.01 P0.02 Q0.03 R0.04 S0.28 T0.07 U0.02 V0.03'],
  ['462', 'Torres de control en ambiente marino', 'A0.01 B0.01 C0.07 E0.03 F0.02 L0.01 M0.04 P0.13 Q0.01 R0.1 S0.18 T0.04 U0.05 V0.01'],
  ['511', 'Alto contenido en rocas y áridos, siderurgia y cemento. Tipologías más representativas: encauzamientos y restauración de ríos', 'B0.01 C0.06 E0.05 M0.01 O0.05 P0.05 R0.12 S0.08'],
  ['521', 'Alto contenido en rocas y áridos, energía y siderurgia. Tipologías más representativas: presas de materiales sueltos y escollera', 'C0.06 E0.13 O0.02 R0.13 S0.08 X0.01'],
  ['522', 'Alto contenido en rocas y áridos, cemento y siderurgia. Tipologías más representativas: obras con gran volumen de hormigón, presas y canales', 'B0.03 C0.14 E0.09 O0.02 R0.15 S0.1 T0.01'],
  ['531', 'Alto contenido en siderurgia, material electrónico y cemento. Tipologías más representativas: obras de automatismos', 'C0.07 E0.02 M0.03 P0.02 R0.05 S0.42 T0.13'],
  ['541', 'Alto contenido en plásticos, siderurgia y energía. Tipologías más representativas: obras de modernización y transformación en regadíos y conducciones de derivados plásticos', 'C0.05 E0.08 P0.15 R0.06 S0.14 T0.01'],
  ['551', 'Alto contenido en material electrónico y siderurgia. Tipologías más representativas: obras de control electrónico y automatización', 'C0.05 E0.03 R0.06 S0.1 T0.23 U0.01'],
  ['561', 'Alto contenido en siderurgia, cemento y rocas y áridos. Tipologías más representativas: instalaciones y conducciones de abastecimiento y saneamiento', 'C0.1 E0.05 P0.02 R0.08 S0.28 T0.01'],
  ['611', 'Obras de dragado para aportación de arenas a playas', 'E0.09 S0.07'],
  ['621', 'Playas artificiales con espigones de bloques', 'C0.26 E0.09 R0.19'],
  ['622', 'Playas artificiales con espigones de escollera', 'E0.15 R0.25'],
  ['631', 'Construcción de paseos marítimos - sin madera', 'C0.14 E0.04 F0.05 L0.03 O0.03 P0.03 R0.15 S0.08 U0.01'],
  ['632', 'Construcción de paseos marítimos - con madera', 'C0.07 E0.03 F0.04 M0.19 R0.08 S0.03'],
  ['641', 'Obras de acondicionamiento del litoral y senderos litorales', 'C0.06 E0.03 L0.01 M0.13 O0.01 R0.16 S0.06'],
  ['711', 'Obras de repoblación forestal', 'E0.04 O0.11 P0.09'],
  ['721', 'Obras forestales con alto contenido en madera y siderurgia', 'E0.03 M0.1 O0.07 P0.05 S0.09'],
  ['811', 'Obras de edificación general', 'A0.04 B0.01 C0.08 E0.01 F0.02 L0.03 M0.08 P0.04 Q0.01 R0.06 S0.15 T0.02 U0.02 V0.01'],
  ['812', 'Obras de edificación general con alto componente de instalaciones', 'A0.04 B0.01 C0.08 E0.01 F0.02 L0.03 M0.04 P0.04 Q0.01 R0.06 S0.15 T0.06 U0.02 V0.01'],
  ['813', 'Obras de edificación general con alto componente de vidrio', 'A0.04 B0.01 C0.08 E0.01 F0.02 L0.03 M0.08 P0.04 Q0.01 R0.06 S0.1 T0.02 U0.02 V0.07'],
  ['821', 'Obras de edificación con alto componente de materiales metálicos e instalaciones. Obras de edificación de oficinas', 'A0.08 B0.01 C0.05 E0.01 F0.02 L0.01 M0.04 P0.03 Q0.01 R0.03 S0.18 T0.08 U0.01 V0.02'],
  ['831', 'Obras de restauración de edificios', 'B0.01 C0.05 E0.01 F0.03 L0.02 M0.02 P0.02 Q0.01 R0.08 S0.11 T0.04 U0.01 V0.02'],
  ['832', 'Obras de restauración de edificios con alto componente de maderas', 'B0.01 C0.02 E0.01 F0.03 L0.02 M0.1 P0.02 Q0.01 R0.08 S0.11 T0.04 U0.01 V0.02']
];

export interface OfficialFormula {
  code: string;
  name: string;
  weights: Readonly<Partial<Record<Material, number>>>;
}
export const FORMULAS: readonly OfficialFormula[] = ROWS.map(([code, name, weights]) => ({
  code,
  name,
  weights: Object.fromEntries(weights.split(' ').map((w) => [w[0], Number(w.slice(1))]))
}));
export const formulaOf = (code: string): OfficialFormula | undefined => FORMULAS.find((f) => f.code === code);
