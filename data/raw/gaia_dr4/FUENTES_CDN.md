# Fuentes de `data/raw/gaia_dr4/cdn`

Gaia DR4 (ESA/Gaia/DPAC, publicada el 2 de diciembre de 2026), tablas bajadas enteras de la copia de archivos de ESA con `node scripts/catalog/descargar_dr4_cdn.js`. Cada Parquet se guarda tal cual en `cdn/<tabla>/data/` y se comprueba con el `_MD5SUM.txt` del producto; `cdn/<tabla>.csv.gz` es la misma tabla en CSV, sin cambiar valores (las tablas grandes, con filas y columnas «—», quedan solo en Parquet). Licencia: CC BY-SA 3.0 IGO.

| Tabla | Producto | Archivos | Bytes | Filas | Columnas | Descarga |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `bh_two_body_orbit` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Performance_verification/BhTwoBodyOrbit/` | 1 | 108214 | 126 | 75 | 2026-12-02 19:50:59 UTC |
| `bright_source_astrometry` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Bright_stars/BrightSourceAstrometry/` | 1 | 46300 | 49 | 62 | 2026-12-02 20:09:39 UTC |
| `dr3_neighbourhood` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Cross_match/Dr3Neighbourhood/` | 1788 | 27779642706 | — | — | 2026-12-02 21:14:41 UTC |
| `gaia_exoplanet_candidates` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Performance_verification/GaiaExoplanetCandidates/` | 1 | 129483 | 9595 | 7 | 2026-12-02 19:50:59 UTC |
| `nearest_stars_dynamics` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Performance_verification/NearestStarsDynamics/` | 1 | 657029 | 1077 | 139 | 2026-12-02 19:50:59 UTC |
| `nss_acceleration_astro` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Non-single_stars/NssAccelerationAstro/` | 1788 | 1158608636 | — | — | 2026-12-02 21:36:26 UTC |
| `nss_acceleration_astro_supp` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Non-single_stars/NssAccelerationAstroSupp/` | 1379 | 51456872 | — | — | 2026-12-02 21:36:26 UTC |
| `nss_masses` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Non-single_stars/NssMasses/` | 1788 | 154751756 | — | — | 2026-12-02 20:43:36 UTC |
| `nss_masses_supp` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Non-single_stars/NssMassesSupp/` | 1722 | 21320871 | — | — | 2026-12-02 20:43:36 UTC |
| `nss_multiple_orbits` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Non-single_stars/NssMultipleOrbits/` | 1477 | 114649912 | — | — | 2026-12-02 21:36:26 UTC |
| `nss_multiple_orbits_supp` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Non-single_stars/NssMultipleOrbitsSupp/` | 563 | 38197482 | — | — | 2026-12-02 21:36:26 UTC |
| `nss_non_linear_spectro` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Non-single_stars/NssNonLinearSpectro/` | 1758 | 50996688 | — | — | 2026-12-02 21:36:26 UTC |
| `nss_resolved_pair` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Non-single_stars/NssResolvedPair/` | 1788 | 8257547613 | — | — | 2026-12-02 20:43:36 UTC |
| `nss_resolved_pair_supp` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Non-single_stars/NssResolvedPairSupp/` | 1406 | 82504273 | — | — | 2026-12-02 20:43:36 UTC |
| `nss_two_body_orbit` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Non-single_stars/NssTwoBodyOrbit/` | 1788 | 2630380705 | — | — | 2026-12-02 20:43:36 UTC |
| `nss_two_body_orbit_supp` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Non-single_stars/NssTwoBodyOrbitSupp/` | 1732 | 124179924 | — | — | 2026-12-02 20:43:36 UTC |
| `nss_vim_fl` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Non-single_stars/NssVimFl/` | 1280 | 26783615 | — | — | 2026-12-02 21:36:26 UTC |
| `optical_pair` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Non-single_stars/OpticalPair/` | 1788 | 190319260 | — | — | 2026-12-02 21:36:26 UTC |
| `resolved_pair_orbit` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Performance_verification/ResolvedPairOrbit/` | 1 | 161239 | 480 | 58 | 2026-12-02 19:50:59 UTC |
| `rv_combined_orbital_solutions` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Performance_verification/RvCombinedOrbitalSolutions/` | 1 | 67196 | 163 | 59 | 2026-12-02 19:50:59 UTC |
| `rv_constrained_multiple_systems` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Performance_verification/RvConstrainedMultipleSystems/` | 1 | 180640 | 165 | 186 | 2026-12-02 21:36:26 UTC |
| `rv_constrained_single_systems` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Performance_verification/RvConstrainedSingleSystems/` | 1 | 236848 | 546 | 92 | 2026-12-02 21:36:26 UTC |
| `vari_cepheid` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Variability/VariCepheid/` | 1537 | 114251790 | — | — | 2026-12-02 21:23:10 UTC |
| `vari_compact_companion` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Variability/VariCompactCompanion/` | 1258 | 22311183 | — | — | 2026-12-02 21:23:10 UTC |
| `vari_eclipsing_binary` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Variability/VariEclipsingBinary/` | 1788 | 400260250 | — | — | 2026-12-02 21:23:10 UTC |
| `vari_flaring_star` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Variability/VariFlaringStar/` | 1770 | 94185993 | — | — | 2026-12-02 21:23:10 UTC |
| `vari_long_period_variable` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Variability/VariLongPeriodVariable/` | 1788 | 440155110 | — | — | 2026-12-02 21:23:10 UTC |
| `vari_planetary_transit` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Variability/VariPlanetaryTransit/` | 585 | 3630965 | 1007 | 7 | 2026-12-02 19:53:00 UTC |
| `vari_rrlyrae` | `https://cdn.gea.esac.esa.int/Gaia/gdr4/Variability/VariRrlyrae/` | 1788 | 188025625 | — | — | 2026-12-02 21:23:10 UTC |
