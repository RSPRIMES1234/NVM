const express = require('express');
const mysql = require('mysql2/promise');
const path = require('path');

const app = express();
const PORT = 3000;

// Serve static frontend files from 'public' directory
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

// MySQL configuration – update as necessary
const dbConfig = {
  host: 'localhost',
  user: 'root',           // your MySQL username
  password: 'n3u3da!',    // your MySQL password
  database: 'stock_history' // your MySQL database name
};

async function getConnection() {
  return mysql.createConnection(dbConfig);
}

// Helper to get latest price date from DB
async function getLatestPriceDate() {
  const conn = await getConnection();
  const [rows] = await conn.execute('SELECT MAX(date) AS latest_date FROM price_history');
  await conn.end();
  if (rows.length && rows[0].latest_date) {
    return rows[0].latest_date;  // string in 'YYYY-MM-DD' form or Date object
  }
  return null;
}

// --- API: Portfolio Value History (MySQL 8+ window functions with latest price date) ---
app.get('/api/portfolio/history', async (req, res) => {
  const { range = 'year' } = req.query;

  // Map range param to days interval
  let days = 365;
  if (range === 'day') days = 1;
  else if (range === 'week') days = 7;
  else if (range === 'month') days = 30;

  try {
    const latestDate = await getLatestPriceDate();
    if (!latestDate) {
      return res.status(500).json({ error: 'No price data available' });
    }

    const conn = await getConnection();

    const sql = `
      WITH dates AS (
        SELECT DISTINCT date FROM price_history
        WHERE date <= ? AND date >= DATE_SUB(?, INTERVAL ${days} DAY)
      ),
      stock_dates AS (
        SELECT s.ticker, d.date
        FROM stocks s CROSS JOIN dates d
      ),
      shares_cumulative AS (
        SELECT
          sd.ticker,
          sd.date,
          COALESCE(
            SUM(pt.shares) OVER (PARTITION BY pt.ticker ORDER BY pt.tx_date ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW),
            0
          ) AS cum_shares
        FROM stock_dates sd
        LEFT JOIN portfolio_transactions pt
          ON pt.ticker = sd.ticker AND pt.tx_date <= sd.date
      ),
      stock_ids AS (
        SELECT ticker, stock_id FROM stocks
      ),
      prices AS (
        SELECT stock_id, date, close
        FROM price_history
        WHERE date <= ? AND date >= DATE_SUB(?, INTERVAL ${days} DAY)
      )
      SELECT
        sc.date,
        SUM(sc.cum_shares * p.close) AS portfolio_value
      FROM shares_cumulative sc
      JOIN stock_ids si ON si.ticker = sc.ticker
      JOIN prices p ON p.stock_id = si.stock_id AND p.date = sc.date
      GROUP BY sc.date
      ORDER BY sc.date ASC;
    `;

    const [rows] = await conn.execute(sql, [latestDate, latestDate, latestDate, latestDate]);
    await conn.end();

    res.json({
      dates: rows.map(r => (typeof r.date === 'string' ? r.date : r.date.toISOString().slice(0, 10))),
      values: rows.map(r => Number(r.portfolio_value) || 0)
    });
  } catch (err) {
    console.error('Error in /api/portfolio/history:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// --- API: Current Portfolio Holdings ---
app.get('/api/portfolio', async (req, res) => {
  try {
    const conn = await getConnection();

    const sql = `
      SELECT
        t.ticker,
        s.company_name,
        s.sector,
        CAST(SUM(t.shares) AS DECIMAL(18, 3)) AS shares,
        COALESCE(
          ROUND(
            SUM(CASE WHEN t.shares > 0 THEN t.shares * t.price ELSE 0 END)
            / NULLIF(SUM(CASE WHEN t.shares > 0 THEN t.shares ELSE 0 END), 0)
          , 2), 0) AS avg_price
      FROM portfolio_transactions t
      JOIN stocks s ON s.ticker = t.ticker
      GROUP BY t.ticker
      HAVING shares != 0
      ORDER BY s.company_name;
    `;

    const [rows] = await conn.execute(sql);
    await conn.end();

    res.json(rows);
  } catch (err) {
    console.error('Error in /api/portfolio:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// --- API: All Tickers for autocomplete/dropdowns ---
app.get('/api/tickers', async (req, res) => {
  try {
    const conn = await getConnection();
    const [rows] = await conn.execute('SELECT ticker, company_name FROM stocks ORDER BY ticker');
    await conn.end();
    res.json(rows);
  } catch (err) {
    console.error('Error in /api/tickers:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// --- API: Sector Allocation for Pie Chart ---
app.get('/api/sector-allocation', async (req, res) => {
  try {
    const latestDate = await getLatestPriceDate();
    if (!latestDate) {
      return res.status(500).json({ error: "Price data not available" });
    }
    const conn = await getConnection();
    const sql = `
      SELECT s.sector, SUM(ph.close * p.shares) AS sector_value
      FROM portfolio_transactions p
      JOIN stocks s ON s.ticker = p.ticker
      JOIN price_history ph ON ph.stock_id = s.stock_id
      WHERE ph.date = ?
      GROUP BY s.sector
      ORDER BY sector_value DESC
    `;
    const [rows] = await conn.execute(sql, [latestDate]);
    await conn.end();
    res.json(rows);
  } catch (err) {
    console.error('Error in /api/sector-allocation:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// --- API: Stocks by Sector for Drilldown ---
app.get('/api/sector-stocks/:sector', async (req, res) => {
  const { sector } = req.params;
  try {
    const conn = await getConnection();
    const sql = `
      SELECT s.ticker, s.company_name, SUM(p.shares) AS shares
      FROM portfolio_transactions p
      JOIN stocks s ON s.ticker = p.ticker
      WHERE s.sector = ?
      GROUP BY s.ticker, s.company_name
      HAVING shares > 0
      ORDER BY shares DESC
    `;
    const [rows] = await conn.execute(sql, [sector]);
    await conn.end();
    res.json(rows);
  } catch (err) {
    console.error('Error in /api/sector-stocks:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.get('/api/latest-price/:ticker', async (req, res) => {
  const { ticker } = req.params;
  try {
    const conn = await getConnection();
    const [stockRows] = await conn.execute(
      "SELECT stock_id FROM stocks WHERE ticker = ? LIMIT 1", [ticker]
    );
    if (stockRows.length === 0) {
      await conn.end();
      return res.status(404).json({ error: "Ticker not found" });
    }
    const stock_id = stockRows[0].stock_id;

    const [priceRows] = await conn.execute(
      `SELECT close FROM price_history WHERE stock_id = ? ORDER BY date DESC LIMIT 1`, [stock_id]
    );
    await conn.end();

    if (priceRows.length === 0) {
      return res.status(404).json({ error: "No price data found" });
    }

    res.json({ close: priceRows[0].close });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Server error" });
  }
});

// Start the server
app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
