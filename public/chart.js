const ctx = document.getElementById('priceChart').getContext('2d');
let chart = null;

async function fetchAndDraw(ticker, range) {
  document.getElementById('message').innerText = '';
  try {
    const res = await fetch(`/api/prices/${ticker}?range=${range}`);
    if (!res.ok) {
      document.getElementById('message').innerText = `No data for ${ticker}`;
      if (chart) chart.destroy();
      return;
    }
    const data = await res.json();
    if (!data.labels.length) {
      document.getElementById('message').innerText = `No data for this ticker/range.`;
      if (chart) chart.destroy();
      return;
    }
    if (chart) chart.destroy();
    chart = new Chart(ctx, {
      type: 'line',
      data: {
        labels: data.labels,
        datasets: [{
          label: `Close (${data.ticker})`,
          data: data.closes,
          borderColor: '#1976d2',
          fill: true,
          backgroundColor: 'rgba(25, 118, 210, 0.10)',
          pointRadius: 1.7,
        }]
      },
      options: {
        responsive: false,
        scales: {
          x: { title: { display: true, text: 'Date' } },
          y: { title: { display: true, text: 'Close Price (USD)' } }
        }
      }
    });
  } catch (err) {
    document.getElementById('message').innerText = 'Error: ' + err.message;
    if (chart) chart.destroy();
  }
}

document.getElementById('controlForm').addEventListener('click', function(e){
  if (e.target.tagName === "BUTTON") {
    e.preventDefault();
    const ticker = document.getElementById('ticker').value.trim().toUpperCase();
    const range = e.target.getAttribute('data-range');
    fetchAndDraw(ticker, range);
  }
});

window.onload = async () => {
  // Fetch tickers for HTML datalist autocomplete
  const datalist = document.getElementById('tickerlist');
  const resp = await fetch('/api/tickers');
  if (resp.ok) {
    const arr = await resp.json();
    arr.forEach(v => {
      const opt = document.createElement('option');
      opt.value = v.ticker;
      opt.label = v.company_name || v.ticker;
      datalist.append(opt);
    });
  }
  fetchAndDraw('AAPL', 'year');
}
