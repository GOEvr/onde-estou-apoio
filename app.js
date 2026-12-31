"use strict";

/* =========================================================
   ONDE ESTOU - APOIO | VERSÃO 2.6
   Bairro pela malha territorial, previsão de bairro e estado de movimento.
   Arquivo: app.js
   Dependência: ./bairros-volta-redonda.geojson
   ========================================================= */

const $ = id => document.getElementById(id);

const setText = (id, value) => {
    const el = $(id);
    if (el) el.textContent = value == null ? "" : String(value);
};

const CONFIG = {
    raioReferencias: 1000,
    intervaloEndereco: 5000,
    intervaloReferencias: 60000,
    deslocamentoEndereco: 100,
    deslocamentoReferencias: 100,
    zoomMapa: 17,
    idioma: "pt-BR",
    tempoMaximoGPS: 20000,
    idadeMaximaGPS: 2000,
    arquivoBairros: "./bairros-volta-redonda.geojson"
};

const state = {
    position: null,
    positionAt: 0,
    watchId: null,
    map: null,
    marker: null,
    accuracyCircle: null,
    voiceOn: false,
    lastSpoken: "",
    address: {
        street: "",
        number: "",
        district: "",
        city: "",
        full: ""
    },
    lastReverseAt: 0,
    lastReversePosition: null,
    lastPoiAt: 0,
    lastPoiPosition: null,
    reverseRequest: 0,
    poiRequest: 0,
    reverseTimer: null,
    poiTimer: null,
    wakeLock: null,
    bairros: null,
    bairrosStatus: "carregando",
    bairroCandidato: "",
    bairroContagem: 0,
    bairroConfirmado: "",
    bairroAncora: null,
    lastBairroSampleTimestamp: 0,
    previsaoBairro: "",
    previsaoContagem: 0
};

/* 1. DISTÂNCIA */

const RAD = Math.PI / 180;

function distanceMeters(a, b) {
    const meanLat = ((a.lat + b.lat) / 2) * RAD;
    const x = (b.lon - a.lon) * RAD * 6371000 * Math.cos(meanLat);
    const y = (b.lat - a.lat) * RAD * 6371000;
    return Math.hypot(x, y);
}

/* 2. AVISOS */

function showWarning(message) {
    const el = $("aviso");
    if (!el) return;
    el.textContent = message;
    el.hidden = false;
}

function clearWarning() {
    const el = $("aviso");
    if (!el) return;
    el.hidden = true;
    el.textContent = "";
}

/* 3. BASE TERRITORIAL - BAIRROS DE VOLTA REDONDA */

async function carregarBairros() {
    try {
        const response = await fetch(CONFIG.arquivoBairros, {
            cache: "no-cache"
        });

        if (!response.ok) {
            throw new Error(`GeoJSON HTTP ${response.status}`);
        }

        const geojson = await response.json();

        if (
            geojson.type !== "FeatureCollection" ||
            !Array.isArray(geojson.features) ||
            geojson.features.length === 0
        ) {
            throw new Error("Arquivo GeoJSON inválido ou vazio.");
        }

        state.bairros = geojson;
        state.bairrosStatus = "carregado";

        console.info(
            "Base territorial carregada:",
            geojson.features.length,
            "bairros."
        );

        if (state.position) {
            atualizarBairroPelaCoordenada();
            atualizarPrevisaoBairro();
        }

        return true;

    } catch (error) {
        state.bairros = null;
        state.bairrosStatus = "erro";

        console.error(
            "Não foi possível carregar a base de bairros:",
            error
        );

        setText(
            "statusEndereco",
            "Base de bairros indisponível. Coordenadas GPS continuam disponíveis."
        );

        return false;
    }
}

/* Verifica se um ponto está sobre um segmento do anel. */

function pontoSobreSegmento(point, a, b) {
    const [x, y] = point;
    const [x1, y1] = a;
    const [x2, y2] = b;

    const dx = x2 - x1;
    const dy = y2 - y1;
    const lengthSquared = dx * dx + dy * dy;

    // Anel GeoJSON pode conter vértices consecutivos repetidos.
    // Um segmento de comprimento zero não pode ser considerado
    // sobreposto por qualquer ponto do mapa.
    const tolerancia = 1e-12;
    if (lengthSquared <= tolerancia * tolerancia) {
        const distancia2 = (x - x1) ** 2 + (y - y1) ** 2;
        return distancia2 <= tolerancia * tolerancia;
    }

    const cross =
        (x - x1) * dy -
        (y - y1) * dx;

    const escala = Math.max(
        1,
        Math.abs(dx) + Math.abs(dy)
    );

    if (Math.abs(cross) > 1e-10 * escala) {
        return false;
    }

    const dot =
        (x - x1) * dx +
        (y - y1) * dy;

    if (dot < -1e-10) return false;

    return dot <= lengthSquared + 1e-10;
}

/* Ray casting, incluindo pontos que estejam exatamente na borda. */

function pontoNoAnel(point, ring) {
    const [x, y] = point;
    let dentro = false;

    for (
        let i = 0, j = ring.length - 1;
        i < ring.length;
        j = i++
    ) {
        const a = ring[j];
        const b = ring[i];

        if (pontoSobreSegmento(point, a, b)) {
            return true;
        }

        const cruza =
            ((b[1] > y) !== (a[1] > y)) &&
            (
                x <
                (a[0] - b[0]) *
                (y - b[1]) /
                (a[1] - b[1]) +
                b[0]
            );

        if (cruza) dentro = !dentro;
    }

    return dentro;
}

function pontoNoPoligono(point, polygon) {
    if (
        !polygon ||
        !polygon.length ||
        !pontoNoAnel(point, polygon[0])
    ) {
        return false;
    }

    // Anéis internos representam buracos.
    for (let i = 1; i < polygon.length; i++) {
        if (pontoNoAnel(point, polygon[i])) {
            return false;
        }
    }

    return true;
}

function identificarBairro(lat, lon) {
    if (
        !state.bairros ||
        !Array.isArray(state.bairros.features)
    ) {
        return "";
    }

    // GeoJSON utiliza [longitude, latitude].
    const point = [lon, lat];

    for (const feature of state.bairros.features) {
        const geometry = feature.geometry;

        if (!geometry) continue;

        let encontrado = false;

        if (geometry.type === "Polygon") {
            encontrado = pontoNoPoligono(
                point,
                geometry.coordinates
            );

        } else if (geometry.type === "MultiPolygon") {
            encontrado = geometry.coordinates.some(
                polygon => pontoNoPoligono(point, polygon)
            );
        }

        if (encontrado) {
            return feature.properties?.NM_BAIRRO || "";
        }
    }

    return "";
}

function atualizarBairroPelaCoordenada() {
    if (!state.position || !state.bairros) return;

    const p = state.position;
    const sampleTimestamp = Number(p.timestamp) || state.positionAt;
    if (sampleTimestamp && sampleTimestamp === state.lastBairroSampleTimestamp) return;
    state.lastBairroSampleTimestamp = sampleTimestamp;
    const district = identificarBairro(p.lat, p.lon);
    const accuracy = Number(p.accuracy);

    // Leituras imprecisas não alteram o bairro confirmado.
    if (!district || !Number.isFinite(accuracy) || accuracy > 60) {
        if (!state.bairroConfirmado) {
            state.address.district = "Bairro não confirmado";
            montarEnderecoCompleto();
            renderPosition();
        }
        console.info("Bairro aguardando GPS mais preciso:", {
            candidato: district || "fora da malha",
            precisao: accuracy,
            confirmado: state.bairroConfirmado || "nenhum"
        });
        return;
    }

    if (district === state.bairroCandidato) {
        state.bairroContagem += 1;
    } else {
        state.bairroCandidato = district;
        state.bairroContagem = 1;
    }

    if (!state.bairroConfirmado) {
        if (state.bairroContagem >= 2) {
            state.bairroConfirmado = district;
            state.bairroAncora = { lat: p.lat, lon: p.lon };
        }
    } else if (district !== state.bairroConfirmado) {
        const deslocamento = state.bairroAncora
            ? distanceMeters(state.bairroAncora, p)
            : 0;

        // A troca exige deslocamento real e duas amostras GPS distintas
        // no novo polígono; leituras repetidas não contam novamente.
        if (deslocamento >= 100 && state.bairroContagem >= 2) {
            state.bairroConfirmado = district;
            state.bairroAncora = { lat: p.lat, lon: p.lon };
        }
    } else {
        state.bairroAncora = state.bairroAncora || { lat: p.lat, lon: p.lon };
    }

    state.address.district = state.bairroConfirmado || "Bairro não confirmado";
    montarEnderecoCompleto();
    renderPosition();

    console.info("Validação do bairro pela malha territorial:", {
        candidato: district,
        leiturasGPSDistintas: state.bairroContagem,
        precisao: Math.round(accuracy),
        confirmado: state.address.district,
        deslocamentoDaAncora: state.bairroAncora
            ? Math.round(distanceMeters(state.bairroAncora, p))
            : 0
    });
}

function projetarCoordenada(lat, lon, heading, metros) {
    const distanciaAngular = metros / 6371000;
    const rumo = heading * RAD;
    const latitude = lat * RAD;
    const lat2 = Math.asin(
        Math.sin(latitude) * Math.cos(distanciaAngular) +
        Math.cos(latitude) * Math.sin(distanciaAngular) * Math.cos(rumo)
    );
    const lon2 = lon * RAD + Math.atan2(
        Math.sin(rumo) * Math.sin(distanciaAngular) * Math.cos(latitude),
        Math.cos(distanciaAngular) - Math.sin(latitude) * Math.sin(lat2)
    );
    return { lat: lat2 / RAD, lon: lon2 / RAD };
}

function atualizarPrevisaoBairro() {
    const p = state.position;
    if (!p || !state.bairros || !state.bairroConfirmado) {
        setText("previsao", "Aguardando identificação do bairro");
        return;
    }

    const accuracy = Number(p.accuracy);
    const speed = Number(p.speed);
    if (!Number.isFinite(speed) || speed < 0.6) {
        state.previsaoBairro = "";
        state.previsaoContagem = 0;
        setText("previsao", "PARADO");
        return;
    }

    if (!Number.isFinite(accuracy) || accuracy > 40 ||
        !Number.isFinite(p.heading) || speed < 1.0) {
        state.previsaoBairro = "";
        state.previsaoContagem = 0;
        setText("previsao", "Deslocamento detectado");
        return;
    }

    let proximoBairro = "";
    let distanciaDivisa = 0;

    // Projeta a trajetória em passos de 10 m até 300 m à frente.
    for (let metros = 10; metros <= 300; metros += 10) {
        const ponto = projetarCoordenada(p.lat, p.lon, p.heading, metros);
        const bairro = identificarBairro(ponto.lat, ponto.lon);
        if (bairro && bairro !== state.bairroConfirmado) {
            proximoBairro = bairro;
            distanciaDivisa = metros;
            break;
        }
    }

    if (!proximoBairro || distanciaDivisa > 250) {
        state.previsaoBairro = "";
        state.previsaoContagem = 0;
        setText("previsao", "Sem mudança de bairro prevista");
        return;
    }

    if (state.previsaoBairro === proximoBairro) {
        state.previsaoContagem += 1;
    } else {
        state.previsaoBairro = proximoBairro;
        state.previsaoContagem = 1;
    }

    if (state.previsaoContagem >= 2) {
        setText("previsao", `Em direção ao bairro ${proximoBairro}`);
    } else {
        setText("previsao", "Verificando direção…");
    }

    console.info("Previsão de bairro:", {
        atual: state.bairroConfirmado,
        previsto: proximoBairro,
        distanciaEstimada: distanciaDivisa,
        precisao: Math.round(accuracy),
        heading: Math.round(p.heading)
    });
}

function montarEnderecoCompleto() {
    state.address.full = [
        state.address.street,
        state.address.number,
        state.address.district,
        state.address.city
    ].filter(Boolean).join(", ");
}

/* 4. INFORMAÇÕES GPS */

function renderPosition() {
    const p = state.position;
    if (!p) return;

    setText("gpsTxt", "GPS ativo");

    const gps = $("gps");
    if (gps) gps.classList.remove("ruim");

    setText(
        "precisao",
        Number.isFinite(p.accuracy)
            ? `${Math.round(p.accuracy)} m`
            : "–"
    );

    setText(
        "coord",
        `${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}`
    );

    setText(
        "vel",
        p.speed != null && p.speed >= 0.6
            ? `${Math.round(p.speed * 3.6)} km/h`
            : "PARADO"
    );

    if (state.address.street) {
        setText("rua", state.address.street);

        setText(
            "altura",
            state.address.number
                ? `Nº ${state.address.number}`
                : ""
        );

        setText(
            "bairro",
            state.address.district || "Bairro não confirmado"
        );

        setText(
            "cidade",
            state.address.city || "Município não identificado"
        );

    } else {
        setText("rua", "Localizando endereço…");
    }
}

/* 5. SENTIDO */

function updateHeading(p) {
    if (p.speed == null || !Number.isFinite(p.speed) || p.speed < 0.6) {
        setText("sentido", "PARADO");
        return;
    }

    if (p.heading == null || !Number.isFinite(p.heading) || p.speed < 1.0) {
        setText("sentido", "Deslocando");
        return;
    }

    const directions = [
        "Norte",
        "Nordeste",
        "Leste",
        "Sudeste",
        "Sul",
        "Sudoeste",
        "Oeste",
        "Noroeste"
    ];

    setText(
        "sentido",
        directions[Math.round(p.heading / 45) % 8]
    );
}

/* 6. MAPA */

function initMap() {
    if (!window.L) {
        setText(
            "mapaStatus",
            "Não foi possível carregar a biblioteca do mapa."
        );
        return;
    }

    state.map = L.map("mapa", {
        zoomControl: true
    }).setView([-22.50, -44.10], 14);

    L.tileLayer(
        "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
        {
            maxZoom: 19,
            attribution:
                '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
        }
    ).addTo(state.map);

    setText("mapaStatus", "Aguardando posição GPS…");
}

function updateMap() {
    const p = state.position;

    if (!state.map || !p) return;

    const latlng = [p.lat, p.lon];

    const radius = Math.max(
        1,
        Number(p.accuracy) || 10
    );

    if (!state.marker) {
        state.marker = L.marker(latlng)
            .addTo(state.map)
            .bindPopup(
                "Posição informada pelo GPS do aparelho"
            );

        state.accuracyCircle = L.circle(latlng, {
            radius,
            color: "#1677ff",
            fillColor: "#1677ff",
            fillOpacity: 0.13,
            weight: 2
        }).addTo(state.map);

        state.map.setView(
            latlng,
            CONFIG.zoomMapa
        );

    } else {
        state.marker.setLatLng(latlng);

        state.accuracyCircle.setLatLng(latlng);
        state.accuracyCircle.setRadius(radius);
    }

    setText(
        "mapaStatus",
        `Marcador: posição GPS. Precisão estimada: ${Math.round(radius)} m.`
    );
}

/* 7. PONTOS DE REFERÊNCIA */

function renderPoiMessage(message) {
    const ul = $("refs");
    if (!ul) return;

    ul.replaceChildren();

    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = message;

    ul.appendChild(li);
}

/* 8. ENDEREÇO - NOMINATIM + BAIRRO IBGE */

function scheduleReverseGeocode() {
    if (state.reverseTimer) {
        clearTimeout(state.reverseTimer);
    }

    state.reverseTimer = setTimeout(
        reverseGeocode,
        1200
    );
}

async function reverseGeocode() {
    const p = state.position;
    if (!p) return;

    if (Date.now() - state.lastReverseAt < CONFIG.intervaloEndereco) return;
    if (state.lastReversePosition &&
        distanceMeters(p, state.lastReversePosition) < CONFIG.deslocamentoEndereco) return;

    const requestId = ++state.reverseRequest;
    const requestPosition = { lat: p.lat, lon: p.lon };

    let address = null;
    let source = "";

    // Reproduz a chamada do aplicativo original: sem parâmetros extras
    // e sem cabeçalhos personalizados.
    try {
        const photonUrl =
            "https://photon.komoot.io/reverse" +
            `?lat=${p.lat.toFixed(6)}&lon=${p.lon.toFixed(6)}`;

        const response = await fetch(photonUrl);
        if (!response.ok) throw new Error(`Photon HTTP ${response.status}`);

        const data = await response.json();
        const feature = data.features && data.features[0];
        if (!feature || !feature.properties) throw new Error("Photon sem resultado");

        const a = feature.properties;
        const coords = feature.geometry && feature.geometry.coordinates || [];
        const featurePosition = { lat: coords[1], lon: coords[0] };

        address = {
            street: a.street || (a.osm_key === "highway" ? a.name : "") || "",
            number: a.housenumber && Number.isFinite(featurePosition.lat) &&
                distanceMeters(featurePosition, requestPosition) < 60
                    ? a.housenumber : "",
            district: a.district || a.locality || "",
            city: a.city || a.town || a.county || ""
        };

        if (!address.street && !address.district) throw new Error("Photon sem dados úteis");
        source = "Photon";

    } catch (photonError) {
        console.warn("Photon indisponível; usando Nominatim como alternativa.", photonError);

        try {
            const url = new URL("https://nominatim.openstreetmap.org/reverse");
            url.search = new URLSearchParams({
                format: "jsonv2",
                lat: String(p.lat),
                lon: String(p.lon),
                zoom: "18",
                addressdetails: "1",
                "accept-language": "pt-BR"
            }).toString();

            const response = await fetch(url.toString(), {
                headers: { "Accept-Language": CONFIG.idioma }
            });
            if (!response.ok) throw new Error(`Nominatim HTTP ${response.status}`);

            const data = await response.json();
            const a = data.address || {};

            address = {
                street: a.road || a.pedestrian || a.footway || a.path ||
                    a.residential || a.cycleway || a.street || "",
                number: a.house_number || "",
                district: a.suburb || a.neighbourhood || a.quarter ||
                    a.city_district || "",
                city: a.city || a.town || a.village || a.municipality ||
                    a.county || ""
            };
            source = "Nominatim";

        } catch (nominatimError) {
            console.warn("Falha nas consultas de endereço.", nominatimError);
            if (requestId === state.reverseRequest) {
                setText("statusEndereco", "Endereço temporariamente indisponível. As coordenadas GPS continuam disponíveis.");
            }
            return;
        }
    }

    if (requestId !== state.reverseRequest) return;

    const currentPosition = state.position;
    if (!currentPosition || distanceMeters(requestPosition, currentPosition) > 100) return;

    // Photon/Nominatim fornecem rua, número e município.
    // O bairro é responsabilidade exclusiva da malha territorial IBGE.
    state.address.street = address.street || "Via não identificada";
    state.address.number = address.number || "";
    state.address.city = address.city || "";

    // O bairro é atualizado somente em amostras GPS novas (onPosition).
    // A consulta de endereço não deve contar como uma segunda leitura.
    montarEnderecoCompleto();

    state.lastReverseAt = Date.now();
    state.lastReversePosition = requestPosition;

    renderPosition();
    if (state.voiceOn) speakAddress();

    setText("statusEndereco", `Rua e bairro estimados pelo OpenStreetMap (${source}).`);

    console.info("Endereço identificado:", {
        coordenadas: requestPosition,
        fonte: source,
        endereco: state.address
    });
}

/* 9. CONSULTA OVERPASS */

function schedulePoiSearch() {
    if (state.poiTimer) {
        clearTimeout(state.poiTimer);
    }

    state.poiTimer = setTimeout(
        searchNearbyPoints,
        1800
    );
}

async function searchNearbyPoints() {
    const p = state.position;
    if (!p) return;

    if (
        Date.now() - state.lastPoiAt <
        CONFIG.intervaloReferencias
    ) {
        return;
    }

    if (
        state.lastPoiPosition &&
        distanceMeters(p, state.lastPoiPosition) <
        CONFIG.deslocamentoReferencias
    ) {
        return;
    }

    const requestId = ++state.poiRequest;

    const requestPosition = {
        lat: p.lat,
        lon: p.lon
    };

    renderPoiMessage(
        "Consultando referências em até 1 km…"
    );

    const query = `
        [out:json][timeout:25];
        (
            nwr(around:${CONFIG.raioReferencias},${p.lat},${p.lon})["name"]["amenity"];
            nwr(around:${CONFIG.raioReferencias},${p.lat},${p.lon})["highway"]["name"];
            nwr(around:${CONFIG.raioReferencias},${p.lat},${p.lon})["name"]["shop"];
            nwr(around:${CONFIG.raioReferencias},${p.lat},${p.lon})["name"]["tourism"];
            nwr(around:${CONFIG.raioReferencias},${p.lat},${p.lon})["name"]["leisure"];
            nwr(around:${CONFIG.raioReferencias},${p.lat},${p.lon})["name"]["healthcare"];
            nwr(around:${CONFIG.raioReferencias},${p.lat},${p.lon})["name"]["historic"];
            nwr(around:${CONFIG.raioReferencias},${p.lat},${p.lon})["name"]["public_transport"];
        );
        out center tags;
    `;

    try {
        const response = await fetch(
            "https://overpass-api.de/api/interpreter",
            {
                method: "POST",
                headers: {
                    "Content-Type":
                        "application/x-www-form-urlencoded;charset=UTF-8"
                },
                body:
                    `data=${encodeURIComponent(query)}`
            }
        );

        if (!response.ok) {
            throw new Error(
                `Overpass HTTP ${response.status}`
            );
        }

        const data = await response.json();

        if (requestId !== state.poiRequest) return;

        const currentPosition = state.position;

        if (
            !currentPosition ||
            distanceMeters(
                requestPosition,
                currentPosition
            ) > 150
        ) {
            return;
        }

        const items = (data.elements || [])
            .map(element => {
                const lat =
                    element.lat ??
                    element.center?.lat;

                const lon =
                    element.lon ??
                    element.center?.lon;

                if (
                    lat == null ||
                    lon == null ||
                    !element.tags?.name
                ) {
                    return null;
                }

                const meters = Math.round(
                    distanceMeters(
                        requestPosition,
                        { lat, lon }
                    )
                );

                const tags = element.tags;
                const isRoad = Boolean(tags.highway && tags.name);
                const amenity = tags.amenity || "";
                const isSchool = ["school", "college", "kindergarten", "university"].includes(amenity);
                const isHealth = Boolean(tags.healthcare) ||
                    ["hospital", "clinic", "doctors", "dentist", "health_post", "pharmacy", "healthcare"].includes(amenity);
                const category = isRoad ? "" :
                    isSchool ? "Unidade escolar" :
                    isHealth ? "Unidade de saúde" :
                    amenity || tags.shop || tags.tourism || tags.leisure ||
                    tags.historic || tags.public_transport || "";

                return {
                    id: `${element.type}/${element.id}`,
                    name: tags.name,
                    meters,
                    category,
                    isRoad,
                    isSchool,
                    isHealth
                };
            })
            .filter(
                item =>
                    item &&
                    item.meters <= CONFIG.raioReferencias
            );

        const allUnique = [
            ...new Map(
                items.map(item => [item.id, item])
            ).values()
        ];

        // Prioriza a via, a unidade de saúde e a unidade escolar mais próximas.
        // Os demais pontos permanecem ordenados por distância.
        const byDistance = (a, b) => a.meters - b.meters;
        const nearestRoad = allUnique.filter(item => item.isRoad).sort(byDistance)[0];
        const nearestHealth = allUnique.filter(item => item.isHealth).sort(byDistance)[0];
        const nearestSchool = allUnique.filter(item => item.isSchool).sort(byDistance)[0];
        const priorityIds = new Set([nearestRoad, nearestHealth, nearestSchool].filter(Boolean).map(item => item.id));
        const otherReferences = allUnique.filter(item => !item.isRoad && !priorityIds.has(item.id)).sort(byDistance);
        const unique = [
            ...(nearestRoad ? [nearestRoad] : []),
            ...(nearestHealth ? [nearestHealth] : []),
            ...(nearestSchool ? [nearestSchool] : []),
            ...otherReferences
        ].slice(0, 10);

        const ul = $("refs");
        if (!ul) return;

        ul.replaceChildren();

        if (!unique.length) {
            renderPoiMessage(
                "Nenhum ponto cadastrado em um raio de 1 km."
            );

            state.lastPoiAt = Date.now();
            state.lastPoiPosition = requestPosition;

            return;
        }

        unique.forEach(item => {
            const li = document.createElement("li");

            const name = document.createElement("span");
            name.className = "poi-name";

            name.textContent = item.isRoad
                ? item.name.toLocaleUpperCase("pt-BR")
                : item.name +
                (
                    item.category
                        ? ` · ${item.category.replaceAll("_", " ")}`
                        : ""
                );

            const distance = document.createElement("span");
            distance.className = "poi-distance";
            distance.textContent = `${item.meters} m`;

            li.append(name, distance);
            if (item.isRoad) li.classList.add("poi-road");
            else if (item.isHealth) li.classList.add("poi-health");
            else if (item.isSchool) li.classList.add("poi-school");
            ul.appendChild(li);
        });

        state.lastPoiAt = Date.now();
        state.lastPoiPosition = requestPosition;

    } catch (error) {
        console.warn(
            "Falha na consulta de pontos próximos:",
            error
        );

        if (requestId === state.poiRequest) {
            renderPoiMessage(
                "Pontos de referência temporariamente indisponíveis."
            );
        }
    }
}

/* 10. RECEBIMENTO GPS */

function onPosition(position) {
    const c = position.coords;

    state.position = {
        lat: c.latitude,
        lon: c.longitude,
        accuracy: c.accuracy,
        speed: c.speed,
        heading: c.heading,
        timestamp: position.timestamp
    };

    state.positionAt = Date.now();

    clearWarning();

    renderPosition();
    updateHeading(state.position);
    updateMap();

    // Identifica o bairro mesmo se a consulta do Nominatim falhar.
    if (state.bairros) {
        atualizarBairroPelaCoordenada();
        atualizarPrevisaoBairro();
    } else {
        setText("previsao", "Carregando base territorial…");
    }

    scheduleReverseGeocode();
    schedulePoiSearch();
}

/* 11. ERROS GPS */

function onPositionError(error) {
    const messages = {
        1: "Permissão de localização negada. Autorize o GPS no navegador.",
        2: "Sinal GPS indisponível. Verifique se a localização está ativada.",
        3: "Tempo esgotado aguardando GPS. Tente novamente em local aberto."
    };

    setText("gpsTxt", "GPS indisponível");

    const gps = $("gps");
    if (gps) gps.classList.add("ruim");

    setText("rua", "Localização indisponível");

    showWarning(
        messages[error.code] ||
        "Não foi possível obter a localização."
    );
}

/* 12. MONITORAMENTO GPS */

function startGps() {
    if (!("geolocation" in navigator)) {
        onPositionError({ code: 2 });
        return;
    }

    if (state.watchId !== null) {
        navigator.geolocation.clearWatch(
            state.watchId
        );
    }

    state.watchId = navigator.geolocation.watchPosition(
        onPosition,
        onPositionError,
        {
            enableHighAccuracy: true,
            maximumAge: CONFIG.idadeMaximaGPS,
            timeout: CONFIG.tempoMaximoGPS
        }
    );
}

/* 13. VOZ */

function speakAddress() {
    if (
        !state.address.full ||
        state.address.full === state.lastSpoken
    ) {
        return;
    }

    if (!("speechSynthesis" in window)) {
        return;
    }

    state.lastSpoken = state.address.full;

    const utterance = new SpeechSynthesisUtterance(
        state.address.full
    );

    utterance.lang = "pt-BR";
    utterance.rate = 1;

    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
}

const voiceButton = $("bVoz");

if (voiceButton) {
    voiceButton.addEventListener("click", () => {
        state.voiceOn = !state.voiceOn;

        voiceButton.setAttribute(
            "aria-pressed",
            String(state.voiceOn)
        );

        setText(
            "bVoz",
            state.voiceOn
                ? "Voz ligada"
                : "Voz desligada"
        );

        if (state.voiceOn) {
            speakAddress();

        } else if ("speechSynthesis" in window) {
            window.speechSynthesis.cancel();
        }
    });
}

/* 14. TEXTO DE LOCALIZAÇÃO */

function locationText() {
    const p = state.position;

    const lat = p.lat.toFixed(6);
    const lon = p.lon.toFixed(6);

    const mapUrl =
        `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=18/${lat}/${lon}`;

    return [
        state.address.full || "Endereço não confirmado",
        mapUrl,
        `Coordenadas: ${lat}, ${lon}`,
        `Precisão GPS informada pelo aparelho: ${Math.round(p.accuracy)} m`
    ].join("\n");
}

/* 15. COPIAR */

const copyButton = $("bCopiar");

if (copyButton) {
    copyButton.addEventListener("click", async () => {
        if (
            !state.position ||
            Date.now() - state.positionAt > 30000
        ) {
            alert(
                "Aguarde uma leitura GPS atualizada."
            );
            return;
        }

        try {
            await navigator.clipboard.writeText(
                locationText()
            );

            setText("bCopiar", "Copiado!");

            setTimeout(() => {
                setText(
                    "bCopiar",
                    "Copiar localização"
                );
            }, 1600);

        } catch (error) {
            console.error(error);

            alert(
                "Não foi possível copiar a localização."
            );
        }
    });
}

/* 16. PÂNICO / APOIO */

const panicButton = $("bPanico");

if (panicButton) {
    panicButton.addEventListener("click", () => {
        if (
            !state.position ||
            Date.now() - state.positionAt > 30000
        ) {
            alert(
                "Aguarde uma leitura GPS atualizada."
            );
            return;
        }

        if (navigator.vibrate) {
            navigator.vibrate([
                200,
                100,
                200,
                100,
                400
            ]);
        }

        const p = state.position;

        const mapUrl =
            `https://www.openstreetmap.org/?mlat=${p.lat}&mlon=${p.lon}#map=18/${p.lat}/${p.lon}`;

        const message = [
            "🚨 *ALERTA / PRECISO DE APOIO*",
            "",
            `📍 ${state.address.full || "Endereço não confirmado"}`,
            mapUrl,
            `Coordenadas: ${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}`,
            `Precisão GPS: ${Math.round(p.accuracy)} metros`,
            `Horário: ${new Date().toLocaleString("pt-BR")}`,
            "",
            "_Enviado pelo app Onde Estou_"
        ].join("\n");

        window.location.href =
            `https://wa.me/?text=${encodeURIComponent(message)}`;
    });
}

/* 17. ABRIR MAPA */

function openMap() {
    if (!state.position) {
        alert("Aguardando posição GPS.");
        return;
    }

    const p = state.position;

    const url =
        `https://www.openstreetmap.org/?mlat=${p.lat}&mlon=${p.lon}#map=18/${p.lat}/${p.lon}`;

    window.open(
        url,
        "_blank",
        "noopener,noreferrer"
    );
}

const mapButton = $("bMapa");

if (mapButton) {
    mapButton.addEventListener("click", openMap);
}

/* 18. CENTRALIZAR */

const centerButton = $("bCentralizar");

if (centerButton) {
    centerButton.addEventListener("click", () => {
        if (state.map && state.position) {
            state.map.setView(
                [
                    state.position.lat,
                    state.position.lon
                ],
                18
            );

        } else {
            alert("Aguardando posição GPS.");
        }
    });
}

/* 19. INSTALAÇÃO PWA */

const closeInstallButton = $("bFecharInst");

if (closeInstallButton) {
    closeInstallButton.addEventListener("click", () => {
        const install = $("inst");

        if (install) {
            install.hidden = true;
        }

        try {
            localStorage.setItem(
                "ondeEstouInstalacaoAvisoFechado",
                "1"
            );
        } catch (_) {}
    });
}

try {
    const dismissed =
        localStorage.getItem(
            "ondeEstouInstalacaoAvisoFechado"
        ) === "1";

    const standalone =
        window.matchMedia(
            "(display-mode: standalone)"
        ).matches ||
        navigator.standalone;

    const install = $("inst");

    if (install && !dismissed && !standalone) {
        install.hidden = false;
    }

} catch (_) {}

/* 20. WAKE LOCK */

async function requestWakeLock() {
    try {
        if ("wakeLock" in navigator) {
            state.wakeLock =
                await navigator.wakeLock.request("screen");
        }

    } catch (error) {
        console.info(
            "Wake Lock não disponível:",
            error
        );
    }
}

/* 21. RETORNO AO APLICATIVO */

document.addEventListener(
    "visibilitychange",
    () => {
        if (!document.hidden) {
            startGps();
            requestWakeLock();
        }
    }
);

/* 22. INICIALIZAÇÃO */

async function initApp() {
    console.log(
        "Onde Estou - Apoio V2.7 iniciado."
    );

    initMap();

    // GPS e base territorial iniciam em paralelo para não atrasar a posição.
    startGps();
    carregarBairros();
    requestWakeLock();
}

initApp();
