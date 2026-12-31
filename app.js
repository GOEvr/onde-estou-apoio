"use strict";

/* =========================================================
   ONDE ESTOU - APOIO
   Versão 2.1
   Arquivo: app.js

   Recursos:
   - Geolocalização GPS
   - Monitoramento contínuo da posição
   - Geocodificação reversa com Nominatim
   - Identificação aprimorada de bairro
   - Mapa Leaflet / OpenStreetMap
   - Círculo de precisão GPS
   - Pontos de referência via Overpass API
   - Compartilhamento pelo WhatsApp
   - Cópia de localização
   - Leitura de endereço por voz
   - Wake Lock
   ========================================================= */


/* =========================================================
   1. ELEMENTOS E CONFIGURAÇÕES
   ========================================================= */

const $ = (id) => document.getElementById(id);

const setText = (id, value) => {
    const element = $(id);

    if (element) {
        element.textContent =
            value == null ? "" : String(value);
    }
};

const CONFIG = {

    raioReferencias: 1000,

    intervaloEndereco: 30000,

    intervaloReferencias: 60000,

    deslocamentoEndereco: 40,

    deslocamentoReferencias: 100,

    zoomMapa: 17,

    idioma: "pt-BR",

    tempoMaximoGPS: 20000,

    idadeMaximaGPS: 2000

};


/* =========================================================
   2. ESTADO DA APLICAÇÃO
   ========================================================= */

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

    wakeLock: null

};


/* =========================================================
   3. CÁLCULO DE DISTÂNCIA
   ========================================================= */

const RAD = Math.PI / 180;

function distanceMeters(a, b) {

    const meanLat =
        ((a.lat + b.lat) / 2) * RAD;

    const x =
        (b.lon - a.lon) *
        RAD *
        6371000 *
        Math.cos(meanLat);

    const y =
        (b.lat - a.lat) *
        RAD *
        6371000;

    return Math.hypot(x, y);

}


/* =========================================================
   4. AVISOS NA INTERFACE
   ========================================================= */

function showWarning(message) {

    const element = $("aviso");

    if (!element) return;

    element.textContent = message;

    element.hidden = false;

}


function clearWarning() {

    const element = $("aviso");

    if (!element) return;

    element.hidden = true;

    element.textContent = "";

}


/* =========================================================
   5. ATUALIZAÇÃO DAS INFORMAÇÕES GPS
   ========================================================= */

function renderPosition() {

    const p = state.position;

    if (!p) return;

    setText("gpsTxt", "GPS ativo");

    const gpsElement = $("gps");

    if (gpsElement) {
        gpsElement.classList.remove("ruim");
    }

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

        p.speed != null && p.speed > 0.5

            ? `${Math.round(p.speed * 3.6)} km/h`

            : ""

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

            state.address.district ||

            "Bairro não identificado"

        );

        setText(

            "cidade",

            state.address.city ||

            "Município não identificado"

        );

        setText(

            "statusEndereco",

            "Endereço estimado pela base cartográfica OpenStreetMap."

        );

    } else {

        setText("rua", "Localizando endereço…");

    }

}


/* =========================================================
   6. IDENTIFICAÇÃO DO SENTIDO DE DESLOCAMENTO
   ========================================================= */

function updateHeading(p) {

    if (

        p.heading == null ||

        !Number.isFinite(p.heading) ||

        p.speed == null ||

        p.speed < 0.8

    ) {

        setText("sentido", "–");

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


/* =========================================================
   7. INICIALIZAÇÃO DO MAPA
   ========================================================= */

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

    }).setView(

        [-22.50, -44.10],

        14

    );


    L.tileLayer(

        "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",

        {

            maxZoom: 19,

            attribution:

                '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'

        }

    ).addTo(state.map);


    setText(

        "mapaStatus",

        "Aguardando posição GPS…"

    );

}


/* =========================================================
   8. ATUALIZAÇÃO DO MAPA
   ========================================================= */

function updateMap() {

    const p = state.position;

    if (!state.map || !p) return;

    const latlng = [

        p.lat,

        p.lon

    ];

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


        state.accuracyCircle = L.circle(

            latlng,

            {

                radius,

                color: "#1677ff",

                fillColor: "#1677ff",

                fillOpacity: 0.13,

                weight: 2

            }

        ).addTo(state.map);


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


/* =========================================================
   9. MENSAGENS DA LISTA DE REFERÊNCIAS
   ========================================================= */

function renderPoiMessage(message) {

    const ul = $("refs");

    if (!ul) return;

    ul.replaceChildren();

    const li = document.createElement("li");

    li.className = "muted";

    li.textContent = message;

    ul.appendChild(li);

}


/* =========================================================
   10. CONSULTA DE ENDEREÇO
   NOMINATIM - OPENSTREETMAP
   ========================================================= */

function scheduleReverseGeocode() {

    if (state.reverseTimer) {

        clearTimeout(state.reverseTimer);

    }

    state.reverseTimer = setTimeout(

        reverseGeocode,

        1200

    );

}


/*
 * Identifica o bairro usando os campos territoriais
 * retornados pelo Nominatim.
 *
 * A prioridade inicial considera city_district,
 * neighbourhood, quarter e suburb.
 *
 * A ordem deverá ser validada em outras localidades,
 * pois a estrutura administrativa varia.
 */

function getDistrict(address) {

    const candidates = [

        address.city_district,

        address.neighbourhood,

        address.quarter,

        address.suburb

    ];

    const selected = candidates.find(value =>

        typeof value === "string" &&

        value.trim() !== ""

    );

    console.log(

        "Campos territoriais do Nominatim:",

        {

            city_district: address.city_district,

            neighbourhood: address.neighbourhood,

            quarter: address.quarter,

            suburb: address.suburb

        }

    );

    console.log(

        "Bairro selecionado:",

        selected || "Não identificado"

    );

    return selected

        ? selected.trim()

        : "";

}


async function reverseGeocode() {

    const p = state.position;

    if (!p) return;


    if (

        Date.now() - state.lastReverseAt <

        CONFIG.intervaloEndereco

    ) {

        return;

    }


    if (

        state.lastReversePosition &&

        distanceMeters(

            p,

            state.lastReversePosition

        ) < CONFIG.deslocamentoEndereco

    ) {

        return;

    }


    const requestId = ++state.reverseRequest;

    const requestPosition = {

        lat: p.lat,

        lon: p.lon

    };


    const url = new URL(

        "https://nominatim.openstreetmap.org/reverse"

    );


    url.search = new URLSearchParams({

        format: "jsonv2",

        lat: String(p.lat),

        lon: String(p.lon),

        zoom: "18",

        addressdetails: "1"

    }).toString();


    try {

        const response = await fetch(

            url.toString(),

            {

                headers: {

                    "Accept-Language": CONFIG.idioma

                }

            }

        );


        if (!response.ok) {

            throw new Error(

                `Nominatim HTTP ${response.status}`

            );

        }


        const data = await response.json();


        if (requestId !== state.reverseRequest) {

            return;

        }


        if (!data || !data.address) {

            throw new Error(

                "Endereço não encontrado"

            );

        }


        const a = data.address;


        const street =

            a.road ||

            a.pedestrian ||

            a.footway ||

            a.path ||

            a.residential ||

            a.cycleway ||

            a.street ||

            "Via não identificada";


        const number =

            a.house_number || "";


        const district = getDistrict(a);


        const city =

            a.city ||

            a.town ||

            a.village ||

            a.municipality ||

            a.county ||

            "";


        /*
         * Não publica uma resposta muito distante
         * da posição GPS atual.
         */

        const currentPosition = state.position;

        if (

            !currentPosition ||

            distanceMeters(

                requestPosition,

                currentPosition

            ) > 100

        ) {

            return;

        }


        state.address = {

            street,

            number,

            district,

            city,

            full: [

                street,

                number,

                district,

                city

            ].filter(Boolean).join(", ")

        };


        state.lastReverseAt = Date.now();

        state.lastReversePosition =

            requestPosition;


        renderPosition();


        if (state.voiceOn) {

            speakAddress();

        }


        console.log(

            "Endereço atualizado:",

            state.address

        );


    } catch (error) {

        console.warn(

            "Falha na consulta de endereço:",

            error

        );


        if (requestId === state.reverseRequest) {

            state.lastReverseAt = Date.now();

            setText(

                "rua",

                "Endereço não confirmado"

            );

            setText("altura", "");

            setText("bairro", "");

            setText("cidade", "");

            setText(

                "statusEndereco",

                "As coordenadas GPS continuam disponíveis."

            );

        }

    }

}


/* =========================================================
   11. CONSULTA DE PONTOS DE REFERÊNCIA
   OVERPASS API
   ========================================================= */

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

        distanceMeters(

            p,

            state.lastPoiPosition

        ) < CONFIG.deslocamentoReferencias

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


        if (requestId !== state.poiRequest) {

            return;

        }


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


        const items =

            (data.elements || [])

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


                const category =

                    element.tags.amenity ||

                    element.tags.healthcare ||

                    element.tags.shop ||

                    element.tags.tourism ||

                    element.tags.leisure ||

                    element.tags.historic ||

                    element.tags.public_transport ||

                    "";


                return {

                    id: `${element.type}/${element.id}`,

                    name: element.tags.name,

                    meters,

                    category

                };

            })

            .filter(item =>

                item &&

                item.meters <= CONFIG.raioReferencias

            );


        const unique = [

            ...new Map(

                items.map(item => [

                    item.id,

                    item

                ])

            ).values()

        ]

        .sort((a, b) => a.meters - b.meters)

        .slice(0, 10);


        const ul = $("refs");

        if (!ul) return;

        ul.replaceChildren();


        if (!unique.length) {

            renderPoiMessage(

                "Nenhum ponto cadastrado em um raio de 1 km."

            );

            return;

        }


        unique.forEach(item => {

            const li = document.createElement("li");

            const name = document.createElement("span");

            name.className = "poi-name";

            name.textContent =

                item.name +

                (

                    item.category

                        ? ` · ${item.category.replaceAll("_", " ")}`

                        : ""

                );


            const distance = document.createElement("span");

            distance.className = "poi-distance";

            distance.textContent = `${item.meters} m`;


            li.append(name, distance);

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


/* =========================================================
   12. RECEBIMENTO DA POSIÇÃO GPS
   ========================================================= */

function onPosition(position) {

    const c = position.coords;


    state.position = {

        lat: c.latitude,

        lon: c.longitude,

        accuracy: c.accuracy,

        speed: c.speed,

        heading: c.heading

    };


    state.positionAt = Date.now();


    clearWarning();


    renderPosition();

    updateHeading(state.position);

    updateMap();


    scheduleReverseGeocode();

    schedulePoiSearch();

}


/* =========================================================
   13. TRATAMENTO DE ERROS GPS
   ========================================================= */

function onPositionError(error) {

    const messages = {

        1:

        "Permissão de localização negada. Autorize o GPS no navegador.",

        2:

        "Sinal GPS indisponível. Verifique se a localização está ativada.",

        3:

        "Tempo esgotado aguardando GPS. Tente novamente em local aberto."

    };


    const message =

        messages[error.code] ||

        "Não foi possível obter a localização.";


    setText(

        "gpsTxt",

        "GPS indisponível"

    );


    const gpsElement = $("gps");

    if (gpsElement) {
        gpsElement.classList.add("ruim");
    }


    setText(

        "rua",

        "Localização indisponível"

    );


    showWarning(message);

}


/* =========================================================
   14. INICIALIZAÇÃO E MONITORAMENTO GPS
   ========================================================= */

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


    state.watchId =

        navigator.geolocation.watchPosition(

            onPosition,

            onPositionError,

            {

                enableHighAccuracy: true,

                maximumAge: CONFIG.idadeMaximaGPS,

                timeout: CONFIG.tempoMaximoGPS

            }

        );

}


/* =========================================================
   15. LEITURA DE ENDEREÇO POR VOZ
   ========================================================= */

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


    const utterance =

        new SpeechSynthesisUtterance(

            state.address.full

        );


    utterance.lang = "pt-BR";

    utterance.rate = 1;


    window.speechSynthesis.cancel();

    window.speechSynthesis.speak(utterance);

}


/* =========================================================
   16. CONTROLE DE VOZ
   ========================================================= */

$("bVoz").addEventListener(

    "click",

    () => {

        state.voiceOn = !state.voiceOn;


        $("bVoz").setAttribute(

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

    }

);


/* =========================================================
   17. PREPARAÇÃO DO TEXTO DE LOCALIZAÇÃO
   ========================================================= */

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


/* =========================================================
   18. BOTÃO COPIAR LOCALIZAÇÃO
   ========================================================= */

$("bCopiar").addEventListener(

    "click",

    async () => {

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


            setText(

                "bCopiar",

                "Copiado!"

            );


            setTimeout(

                () => {

                    setText(

                        "bCopiar",

                        "Copiar localização"

                    );

                },

                1600

            );


        } catch (error) {

            console.error(error);


            alert(

                "Não foi possível copiar a localização."

            );

        }

    }

);


/* =========================================================
   19. BOTÃO DE PÂNICO / APOIO
   ========================================================= */

$("bPanico").addEventListener(

    "click",

    () => {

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

    }

);


/* =========================================================
   20. ABRIR MAPA COMPLETO
   ========================================================= */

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


$("bMapa").addEventListener(

    "click",

    openMap

);


/* =========================================================
   21. CENTRALIZAR MAPA
   ========================================================= */

$("bCentralizar").addEventListener(

    "click",

    () => {

        if (

            state.map &&

            state.position

        ) {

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

    }

);


/* =========================================================
   22. INSTALAÇÃO / PWA
   ========================================================= */

$("bFecharInst").addEventListener(

    "click",

    () => {

        $("inst").hidden = true;


        try {

            localStorage.setItem(

                "ondeEstouInstalacaoAvisoFechado",

                "1"

            );

        } catch (_) {}

    }

);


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


    if (!dismissed && !standalone) {

        $("inst").hidden = false;

    }

} catch (_) {}


/* =========================================================
   23. WAKE LOCK
   ========================================================= */

async function requestWakeLock() {

    try {

        if ("wakeLock" in navigator) {

            state.wakeLock =

                await navigator.wakeLock.request(

                    "screen"

                );

        }

    } catch (error) {

        console.info(

            "Wake Lock não disponível:",

            error

        );

    }

}


/* =========================================================
   24. RETORNO AO APLICATIVO
   ========================================================= */

document.addEventListener(

    "visibilitychange",

    () => {

        if (!document.hidden) {

            startGps();

            requestWakeLock();

        }

    }

);


/* =========================================================
   25. INICIALIZAÇÃO GERAL
   ========================================================= */

function initApp() {

    console.log(

        "Onde Estou - Apoio V2.1 iniciado."

    );


    initMap();

    startGps();

    requestWakeLock();

}


/* =========================================================
   26. EXECUÇÃO
   ========================================================= */

initApp();
