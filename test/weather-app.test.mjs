import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Script } from 'node:vm';

const require = createRequire(import.meta.url);
const weatherTestKey = 'test-weather-key';
const pageMarkup = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
const weatherForecast = {
  name: 'São Paulo',
  sys: { country: 'BR' },
  weather: [{ main: 'Clouds', description: 'broken clouds', icon: '04d' }],
  main: { temp: 293, feels_like: 292, temp_min: 291, temp_max: 294, humidity: 70 },
  wind: { speed: 3 },
};
let buildDirectory;
let weatherBundle;

before(() => {
  buildDirectory = mkdtempSync(join(tmpdir(), 'weather-app-test-'));
  // Compile the entry point people actually use without overwriting the published bundle.
  execFileSync(process.execPath, [require.resolve('webpack-cli/bin/cli.js'), '--output-path', buildDirectory], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, OPENWEATHER_API_KEY: weatherTestKey },
  });
  weatherBundle = new Script(readFileSync(join(buildDirectory, 'main.js'), 'utf8'), {
    filename: 'main.js',
  });
});

after(() => {
  if (buildDirectory !== undefined) {
    rmSync(buildDirectory, { recursive: true, force: true });
  }
});

class WeatherPageElement {
  style = {};
  value = '';
  textContent = '';
  attributes = new Map();
  listeners = new Map();

  addEventListener(event, listener) {
    const listeners = this.listeners.get(event) ?? [];
    this.listeners.set(event, [...listeners, listener]);
  }

  click() {
    for (const listener of this.listeners.get('click') ?? []) {
      listener();
    }
  }

  setAttribute(name, value) {
    this.attributes.set(name, value);
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }
}

class WeatherSessionStorage {
  values = new Map();

  getItem(key) {
    return this.values.get(String(key)) ?? null;
  }

  setItem(key, value) {
    this.values.set(String(key), String(value));
  }
}

class WeatherApiFake {
  requestedUrls = [];

  constructor(ok = true) {
    this.ok = ok;
  }

  async fetch(url) {
    this.requestedUrls.push(new URL(url));
    return this;
  }

  async json() {
    assert.equal(this.ok, true, 'A failed response should not be rendered');
    return weatherForecast;
  }
}

class WeatherPage {
  elements = new Map(Array.from(pageMarkup.matchAll(/\bid="([^"]+)"/g), ([, id]) => [id, new WeatherPageElement()]));

  getElementById(id) {
    const element = this.elements.get(id);
    assert.ok(element, `Expected an element with id "${id}" in dist/index.html`);
    return element;
  }

  async open(sessionStorage, weatherApi) {
    weatherBundle.runInNewContext({
      document: this,
      window: {},
      sessionStorage,
      fetch: weatherApi.fetch.bind(weatherApi),
    });
    // Let the bundle's asynchronous request and rendering finish after page load.
    await setImmediate();
  }
}

async function loadForecastAfterCityEntry(city, weatherApi) {
  const sessionStorage = new WeatherSessionStorage();
  const cityForm = new WeatherPage();
  await cityForm.open(sessionStorage, weatherApi);
  cityForm.getElementById('input-getCity').value = city;
  cityForm.getElementById('button-getCity').click();

  const forecastPage = new WeatherPage();
  await forecastPage.open(sessionStorage, weatherApi);
  return forecastPage;
}

test('opening the page without a city does not call the weather API', async () => {
  const weatherApi = new WeatherApiFake();
  const page = new WeatherPage();
  await page.open(new WeatherSessionStorage(), weatherApi);
  assert.equal(weatherApi.requestedUrls.length, 0);
  assert.equal(page.getElementById('output-name').textContent, '');
});

test('a city entered on the page is stored and requested after reload', async () => {
  const weatherApi = new WeatherApiFake();
  await loadForecastAfterCityEntry('São Paulo & região', weatherApi);

  assert.equal(weatherApi.requestedUrls.length, 1);
  const [url] = weatherApi.requestedUrls;
  assert.equal(url.origin, 'https://api.openweathermap.org');
  assert.equal(url.pathname, '/data/2.5/weather');
  assert.equal(url.searchParams.get('q'), 'São Paulo & região');
  assert.equal(url.searchParams.get('appid'), weatherTestKey);
});

test('a successful request displays the forecast in Celsius', async () => {
  const page = await loadForecastAfterCityEntry('São Paulo', new WeatherApiFake());

  assert.equal(page.getElementById('output-data').style.display, 'block');
  assert.equal(page.getElementById('output-name').textContent, 'São Paulo , BR');
  assert.equal(page.getElementById('output-weather').textContent, 'Clouds , broken clouds');
  assert.equal(page.getElementById('output-temp').textContent, '20.0 °C');
  assert.equal(page.getElementById('output-humidity').textContent, 'Humidity 70 %');
  assert.equal(page.getElementById('output-wind').textContent, 'Wind 3 meter/sec');
});

test('the unit buttons switch to Fahrenheit and back to Celsius', async () => {
  const page = await loadForecastAfterCityEntry('São Paulo', new WeatherApiFake());

  page.getElementById('buttom-fahrenheit').click();
  await setImmediate();
  assert.equal(page.getElementById('output-temp').textContent, '68.0 °F');
  assert.equal(page.getElementById('output-feel').textContent, 'Feels like 66.2 °F');

  page.getElementById('buttom-celsius').click();
  await setImmediate();
  assert.equal(page.getElementById('output-temp').textContent, '20.0 °C');
});

test('an unsuccessful request hides the forecast', async () => {
  const weatherApi = new WeatherApiFake(false);
  const page = await loadForecastAfterCityEntry('São Paulo', weatherApi);
  assert.equal(weatherApi.requestedUrls.length, 1);
  assert.equal(page.getElementById('output-data').style.display, 'none');
  assert.equal(page.getElementById('output-name').textContent, '');
});
