# Fuentes de `data/raw/gaia_dr4/cdn`

Gaia DR4 (ESA/Gaia/DPAC, publicada el 2 de diciembre de 2026), tablas bajadas enteras de la copia de archivos de ESA con `node scripts/catalog/descargar_dr4_cdn.js`. Cada Parquet se guarda tal cual en `cdn/<tabla>/data/` y se comprueba con el `_MD5SUM.txt` del producto; `cdn/<tabla>.csv.gz` es la misma tabla en CSV, sin cambiar valores (las tablas grandes, con filas y columnas «—», quedan solo en Parquet). Licencia: CC BY-SA 3.0 IGO.

| Tabla | Producto | Archivos | Bytes | Filas | Columnas | Descarga |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `bh_two_body_orbit` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Performance_verification/BhTwoBodyOrbit/` | 1 | 108214 | 126 | 75 | 2026-12-02 19:50:59 UTC |
| `bright_source_astrometry` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Bright_stars/BrightSourceAstrometry/` | 1 | 46300 | 49 | 62 | 2026-12-02 20:09:39 UTC |
| `gaia_exoplanet_candidates` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Performance_verification/GaiaExoplanetCandidates/` | 1 | 129483 | 9595 | 7 | 2026-12-02 19:50:59 UTC |
| `nearest_stars_dynamics` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Performance_verification/NearestStarsDynamics/` | 1 | 657029 | 1077 | 139 | 2026-12-02 19:50:59 UTC |
| `nss_masses` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Non-single_stars/NssMasses/` | 1788 | 154751756 | — | — | 2026-12-02 20:43:36 UTC |
| `nss_masses_supp` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Non-single_stars/NssMassesSupp/` | 1722 | 21320871 | — | — | 2026-12-02 20:43:36 UTC |
| `nss_resolved_pair` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Non-single_stars/NssResolvedPair/` | 1788 | 8257547613 | — | — | 2026-12-02 20:43:36 UTC |
| `nss_resolved_pair_supp` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Non-single_stars/NssResolvedPairSupp/` | 1406 | 82504273 | — | — | 2026-12-02 20:43:36 UTC |
| `nss_two_body_orbit` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Non-single_stars/NssTwoBodyOrbit/` | 1788 | 2630380705 | — | — | 2026-12-02 20:43:36 UTC |
| `nss_two_body_orbit_supp` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Non-single_stars/NssTwoBodyOrbitSupp/` | 1732 | 124179924 | — | — | 2026-12-02 20:43:36 UTC |
| `resolved_pair_orbit` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Performance_verification/ResolvedPairOrbit/` | 1 | 161239 | 480 | 58 | 2026-12-02 19:50:59 UTC |
| `rv_combined_orbital_solutions` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Performance_verification/RvCombinedOrbitalSolutions/` | 1 | 67196 | 163 | 59 | 2026-12-02 19:50:59 UTC |
| `vari_planetary_transit` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Variability/VariPlanetaryTransit/` | 585 | 3630965 | 1007 | 7 | 2026-12-02 19:53:00 UTC |
