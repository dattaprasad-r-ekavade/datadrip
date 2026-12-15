export const GOOGLE_ADS_SHEETS_SCRIPT_TEMPLATE = `// Paste into Google Ads -> Tools -> Bulk Actions -> Scripts (Read-Only Export)
// Replace SPREADSHEET_URL with an agency-owned Google Sheet URL.
function main() {
  var SPREADSHEET_URL = "PASTE_YOUR_GOOGLE_SHEET_URL_HERE";
  var sheet = SpreadsheetApp.openByUrl(SPREADSHEET_URL).getActiveSheet();
  sheet.clear();
  sheet.appendRow(["Day", "Campaign ID", "Campaign", "Cost", "Impressions", "Clicks", "Conversions", "Conv. value", "Currency"]);
  var query = "SELECT segments.date, campaign.id, campaign.name, metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value, customer.currency_code FROM campaign WHERE segments.date DURING LAST_30_DAYS";
  var rows = AdsApp.search(query);
  while (rows.hasNext()) {
    var r = rows.next();
    sheet.appendRow([
      r.segments.date,
      r.campaign.id,
      r.campaign.name,
      (Number(r.metrics.costMicros || 0) / 1000000).toFixed(2),
      Number(r.metrics.impressions || 0),
      Number(r.metrics.clicks || 0),
      Number(r.metrics.conversions || 0),
      r.metrics.conversionsValue != null ? Number(r.metrics.conversionsValue) : "",
      r.customer.currencyCode || "INR"
    ]);
  }
}`;
