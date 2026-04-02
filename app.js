const DEFAULT_CENTER = [20.5937, 78.9629];
const FOOD_AMENITIES = "restaurant|fast_food|cafe|food_court|ice_cream";

const map = L.map("map").setView(DEFAULT_CENTER, 5);

L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
  attribution: "&copy; OpenStreetMap contributors",
}).addTo(map);

const statusBox = document.getElementById("statusBox");
const statsBox = document.getElementById("statsBox");
const cafeList = document.getElementById("cafeList");
const locateBtn = document.getElementById("locateBtn");
const radiusSelect = document.getElementById("radiusSelect");
const radiusChip = document.getElementById("radiusChip");

const userIcon = L.icon({
  iconUrl: "https://cdn-icons-png.flaticon.com/512/64/64113.png",
  iconSize: [36, 36],
  iconAnchor: [18, 36],
});

const cafeIcon = L.icon({
  iconUrl: "https://cdn-icons-png.flaticon.com/512/3075/3075977.png",
  iconSize: [32, 32],
  iconAnchor: [16, 32],
});

let userMarker;
let radiusCircle;
let cafeMarkers = [];
let cachedCafes = [];
let userLocation = null;

locateBtn.addEventListener("click", locateUser);
radiusSelect.addEventListener("change", () => {
  updateRadiusLabels();

  if (userLocation) {
    drawUserArea(userLocation.lat, userLocation.lon);
    findFoodOutlets(userLocation.lat, userLocation.lon);
  }
});

updateRadiusLabels();
locateUser();

function locateUser() {
  statusBox.textContent = "Finding your location and nearby food outlets...";
  statsBox.textContent = `Looking up places within ${formatRadius(getSearchRadiusMeters())}...`;
  locateBtn.disabled = true;
  locateBtn.textContent = "Locating...";

  navigator.geolocation.getCurrentPosition(
    async (position) => {
      const lat = position.coords.latitude;
      const lon = position.coords.longitude;
      userLocation = { lat, lon };

      drawUserArea(lat, lon);
      await findFoodOutlets(lat, lon);

      locateBtn.disabled = false;
      locateBtn.textContent = "Refresh Nearby";
    },
    () => {
      userLocation = null;
      statusBox.textContent = "Location access was denied. Enable it to search nearby food outlets.";
      statsBox.textContent = "Showing map only. Nearby search needs your location.";
      renderCafeList([]);
      locateBtn.disabled = false;
      locateBtn.textContent = "Try Again";
    },
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
  );
}

function drawUserArea(lat, lon) {
  map.setView([lat, lon], 14);
  const searchRadiusMeters = getSearchRadiusMeters();

  if (userMarker) {
    userMarker.setLatLng([lat, lon]);
  } else {
    userMarker = L.marker([lat, lon], { icon: userIcon })
      .addTo(map)
      .bindPopup("You are here");
  }

  if (radiusCircle) {
    radiusCircle.setLatLng([lat, lon]);
    radiusCircle.setRadius(searchRadiusMeters);
  } else {
    radiusCircle = L.circle([lat, lon], {
      radius: searchRadiusMeters,
      color: "#b6462f",
      fillColor: "#d9624a",
      fillOpacity: 0.12,
      weight: 2,
    }).addTo(map);
  }
}

async function findFoodOutlets(lat, lon) {
  clearCafeMarkers();
  renderLoadingState();
  const searchRadiusMeters = getSearchRadiusMeters();

  const query = `
    [out:json][timeout:25];
    (
      nwr["amenity"~"^(${FOOD_AMENITIES})$"](around:${searchRadiusMeters},${lat},${lon});
      nwr["shop"="bakery"](around:${searchRadiusMeters},${lat},${lon});
    );
    out center tags;
  `;

  try {
    const response = await fetch("https://overpass-api.de/api/interpreter", {
      method: "POST",
      body: query,
    });

    if (!response.ok) {
      throw new Error("Unable to reach the food outlet service right now.");
    }

    const data = await response.json();
    const cafes = dedupePlaces(data.elements || [])
      .map((cafe) => normalizeCafe(cafe, lat, lon))
      .filter(Boolean)
      .sort((a, b) => a.distanceMeters - b.distanceMeters);

    cachedCafes = cafes;
    addCafeMarkers(cafes);
    renderCafeList(cafes);
    updateStats(cafes);
  } catch (error) {
    console.error(error);
    cachedCafes = [];
    statusBox.textContent = "Food outlet search is temporarily unavailable. Please try again in a moment.";
    statsBox.textContent = "We could not load place details right now.";
    renderCafeList([]);
  }
}

function dedupePlaces(places) {
  const seen = new Set();

  return places.filter((place) => {
    const cafeLat = place.lat ?? place.center?.lat;
    const cafeLon = place.lon ?? place.center?.lon;
    const tags = place.tags || {};
    const key = tags.name
      ? `${tags.name.trim().toLowerCase()}-${cafeLat}-${cafeLon}`
      : `${place.type}-${place.id}`;

    if (seen.has(key)) {
      return false;
    }

    seen.add(key);
    return true;
  });
}

function normalizeCafe(cafe, userLat, userLon) {
  const cafeLat = cafe.lat ?? cafe.center?.lat;
  const cafeLon = cafe.lon ?? cafe.center?.lon;

  if (typeof cafeLat !== "number" || typeof cafeLon !== "number") {
    return null;
  }

  const tags = cafe.tags || {};
  const name = tags.name || "Cafe";
  const address = [
    tags["addr:housenumber"],
    tags["addr:street"],
    tags["addr:suburb"],
    tags["addr:city"],
  ].filter(Boolean).join(", ") || tags["addr:full"] || "Address not available";

  const rating = extractRating(tags);
  const distanceMeters = haversineDistance(userLat, userLon, cafeLat, cafeLon);
  const placeType = getPlaceType(tags);

  return {
    id: `${cafe.type}-${cafe.id}`,
    name,
    address,
    lat: cafeLat,
    lon: cafeLon,
    rating,
    distanceMeters,
    placeType,
    cuisine: tags.cuisine || null,
    openingHours: tags.opening_hours || null,
  };
}

function getPlaceType(tags) {
  const amenityType = tags.amenity;
  if (amenityType === "restaurant") return "Restaurant";
  if (amenityType === "fast_food") return "Fast food";
  if (amenityType === "cafe") return "Cafe";
  if (amenityType === "food_court") return "Food court";
  if (amenityType === "ice_cream") return "Ice cream";
  if (tags.shop === "bakery") return "Bakery";
  return "Food outlet";
}

function extractRating(tags) {
  const rawRating = tags.stars || tags.rating || tags["rating:overall"] || tags["google_rating"];
  if (!rawRating) {
    return null;
  }

  const match = String(rawRating).match(/\d+(\.\d+)?/);
  return match ? Number(match[0]).toFixed(1) : null;
}

function addCafeMarkers(cafes) {
  cafes.forEach((cafe, index) => {
    const marker = L.marker([cafe.lat, cafe.lon], { icon: cafeIcon }).addTo(map);
    marker.bindPopup(createPopupHtml(cafe, index + 1));
    marker.on("click", () => focusCafeCard(cafe.id));
    cafeMarkers.push(marker);
  });
}

function clearCafeMarkers() {
  cafeMarkers.forEach((marker) => map.removeLayer(marker));
  cafeMarkers = [];
}

function createPopupHtml(cafe, rank) {
  const ratingLine = cafe.rating ? `Rating: ${cafe.rating}/5` : "Rating not available";
  const directionsUrl = getDirectionsUrl(cafe);
  return `
    <div>
      <b>#${rank} ${escapeHtml(cafe.name)}</b><br>
      ${escapeHtml(cafe.placeType)}<br>
      ${escapeHtml(formatDistance(cafe.distanceMeters))}<br>
      ${escapeHtml(ratingLine)}<br>
      ${escapeHtml(cafe.address)}<br><br>
      <a href="${escapeHtml(directionsUrl)}" target="_blank" rel="noopener noreferrer">Get directions</a>
    </div>
  `;
}

function renderLoadingState() {
  statusBox.textContent = `Searching for food outlets within ${formatRadius(getSearchRadiusMeters())}...`;
  cafeList.innerHTML = '<div class="empty-state">Loading nearby food outlets...</div>';
}

function renderCafeList(cafes) {
  if (!cafes.length) {
    cafeList.innerHTML = '<div class="empty-state">No food outlets found nearby yet. Try refreshing or moving to a busier area.</div>';
    return;
  }

  cafeList.innerHTML = cafes
    .map((cafe, index) => `
      <article class="cafe-card" id="cafe-${cafe.id}">
        <h3>${index + 1}. ${escapeHtml(cafe.name)}</h3>
        <div class="cafe-meta">
          <span>${escapeHtml(formatDistance(cafe.distanceMeters))}</span>
          <span>${escapeHtml(cafe.placeType)}</span>
          <span class="rating-pill">${cafe.rating ? `Rating ${escapeHtml(cafe.rating)}/5` : 'Rating N/A'}</span>
          ${cafe.openingHours ? `<span>${escapeHtml(compactText(cafe.openingHours))}</span>` : ""}
        </div>
        <p class="cafe-address">${escapeHtml(cafe.address)}</p>
        <div class="cafe-actions">
          <button type="button" data-cafe-id="${cafe.id}">Show on map</button>
          <a href="${escapeHtml(getDirectionsUrl(cafe))}" target="_blank" rel="noopener noreferrer">Directions</a>
        </div>
      </article>
    `)
    .join("");

  cafeList.querySelectorAll("button[data-cafe-id]").forEach((button) => {
    button.addEventListener("click", () => {
      const cafe = cachedCafes.find((item) => item.id === button.dataset.cafeId);
      if (!cafe) {
        return;
      }
      map.setView([cafe.lat, cafe.lon], 17);
      const marker = cafeMarkers[cachedCafes.indexOf(cafe)];
      if (marker) {
        marker.openPopup();
      }
      focusCafeCard(cafe.id);
    });
  });
}

function updateStats(cafes) {
  const ratedCount = cafes.filter((cafe) => cafe.rating).length;
  statusBox.textContent = `Found ${cafes.length} food outlets within ${formatRadius(getSearchRadiusMeters())}. Ratings are shown when OpenStreetMap provides them.`;
  statsBox.textContent = `${cafes.length} food outlets found. ${ratedCount} have ratings available.`;
}

function focusCafeCard(cafeId) {
  const card = document.getElementById(`cafe-${cafeId}`);
  if (!card) {
    return;
  }

  card.scrollIntoView({ behavior: "smooth", block: "nearest" });
  card.animate(
    [
      { transform: "scale(1)", boxShadow: "0 18px 40px rgba(70, 45, 24, 0.14)" },
      { transform: "scale(1.01)", boxShadow: "0 22px 44px rgba(70, 45, 24, 0.22)" },
      { transform: "scale(1)", boxShadow: "0 18px 40px rgba(70, 45, 24, 0.14)" },
    ],
    { duration: 700, easing: "ease" }
  );
}

function formatDistance(distanceMeters) {
  return distanceMeters < 1000
    ? `${Math.round(distanceMeters)} m away`
    : `${(distanceMeters / 1000).toFixed(1)} km away`;
}

function compactText(value) {
  return value.length > 38 ? `${value.slice(0, 35)}...` : value;
}

function getSearchRadiusMeters() {
  return Number(radiusSelect.value) || 10000;
}

function formatRadius(radiusMeters) {
  return `${radiusMeters / 1000} km`;
}

function updateRadiusLabels() {
  radiusChip.textContent = `${formatRadius(getSearchRadiusMeters())} radius`;
}

function getDirectionsUrl(cafe) {
  const destination = `${cafe.lat},${cafe.lon}`;

  if (userLocation) {
    const origin = `${userLocation.lat},${userLocation.lon}`;
    return `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(destination)}&travelmode=driving`;
  }

  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(destination)}`;
}

function haversineDistance(lat1, lon1, lat2, lon2) {
  const toRadians = (value) => (value * Math.PI) / 180;
  const earthRadius = 6371000;
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return earthRadius * c;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
