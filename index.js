import express from "express";
import {Pool} from "pg";
import 'dotenv/config';

const app = express();
const port = 3000;

// Middleware to use EJS
app.set('view engine', 'ejs');
// MANDATORY: Middleware to serve static files from the 'public' directory
app.use(express.static('public'));

// --- Database Configuration ---
const pool = new Pool({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD, 
    port: process.env.DB_PORT,
    max: 20,
    idleTimeoutMillis: 30000
});

pool.on('error',(err) => {
    console.error('Unexpected error on idle client', err);
});

// --- Helper Functions ---

/**
 * Aggregates monthly performance data into key summary metrics.
 * This function calculates weighted averages where appropriate (e.g., wage rate, avg days/HH, NRM %).
 * @param {Array<Object>} rawData - The array of monthly data rows from the database.
 * @returns {Object|null} An object containing aggregated key metrics, or null if no data.
 */
function aggregatePerformanceData(rawData) {
    if (!rawData || rawData.length === 0) {
        return null;
    }

    const totalMonths = rawData.length;

    // Use a single reduce operation for all sums (simplified and cleaner)
    const aggregatedSums = rawData.reduce((acc, row) => {
        const exp = parseFloat(row.total_exp) || 0;
        const hhsWorked = parseInt(row.total_households_worked) || 0;
        const persondays = parseInt(row.persondays_of_central_liability_so_far) || 0;
        const works = parseInt(row.number_of_completed_works) || 0;
        const hundredHHS = parseInt(row.total_no_of_hhs_completed_100_days_of_wage_employment) || 0;
        const wageRate = parseFloat(row.average_wage_rate_per_day_per_person) || 0;
        const avgDaysPerHH = parseFloat(row.average_days_of_employment_provided_per_household) || 0;
        const timelyPaymentPercent = parseFloat(row.percentage_payments_generated_within_15_days) || 0;
        const nrmExpPercent = parseFloat(row.percent_of_nrm_expenditure) || 0;


        acc.totalExp += exp;
        acc.totalHouseholdsWorked += hhsWorked;
        acc.totalPersondays += persondays;
        acc.completedWorks += works;
        acc.hundredDayHHS += hundredHHS;
        // Weighted sums for Averages
        acc.weightedWageRateSum += wageRate * persondays;
        acc.weightedAvgDaysSum += avgDaysPerHH * hhsWorked;
        
        // Weighted NRM Sum (Total NRM Expenditure in Thousands)
        acc.weightedNrmSum += (nrmExpPercent / 100) * exp;

        // Simple sum for Timely Payment Percentage
        acc.timelyPaymentSum += timelyPaymentPercent;

        return acc;
    }, {
        totalExp: 0,
        totalHouseholdsWorked: 0,
        totalPersondays: 0,
        completedWorks: 0,
        hundredDayHHS: 0,
        weightedWageRateSum: 0,
        weightedAvgDaysSum: 0,
        weightedNrmSum: 0,
        timelyPaymentSum: 0
    });

    const { 
        totalExp, totalHouseholdsWorked, totalPersondays, completedWorks, hundredDayHHS,
        weightedWageRateSum, weightedAvgDaysSum, weightedNrmSum, timelyPaymentSum
    } = aggregatedSums;

    // Calculate Weighted Averages
    const averageWageRate = totalPersondays > 0 ? (weightedWageRateSum / totalPersondays) : 0;
    const avgDaysPerHH = totalHouseholdsWorked > 0 ? (weightedAvgDaysSum / totalHouseholdsWorked) : 0;
    
    // NRM Exp % (Weighted): (Total NRM Exp / Total Exp) * 100
    const nrmExp = totalExp > 0 ? (weightedNrmSum / totalExp) * 100 : 0;

    // Calculate Simple Average for Timely Payment Percentage
    const timelyPayment = totalMonths > 0 ? timelyPaymentSum / totalMonths : 0;


    return {
        // District/Year specific properties
        // NOTE: The `district_name` property in rawData might still be mixed-case (e.g., 'Dharashiv')
        // but the 'district' variable passed to the EJS template from the route is uppercase, 
        // which is what is displayed on the report card. We leave this as-is to use the actual stored value.
        district: rawData[0].district_name || 'State/Aggregated',
        fin_year: rawData[0].fin_year, 

        // Core Metrics
        // CORRECTED: Assuming total_exp is in Thousands, divide by 10,000 to get Crores
        total_exp_crore: (totalExp / 10000).toFixed(2), 
        total_hhs_worked_lakh: (totalHouseholdsWorked / 100000).toFixed(2), // Convert to Lakh (10^5)
        total_persondays_lakh: (totalPersondays / 100000).toFixed(2), // Convert to Lakh (10^5)
        completed_works: completedWorks,
        hundred_day_hhs: hundredDayHHS,

        // Performance Rates (Averages)
        avg_wage_rate: averageWageRate.toFixed(2),
        avg_days_per_hh: avgDaysPerHH.toFixed(1),
        timely_payment_percent: timelyPayment.toFixed(1),
        // NRM is now a weighted average
        nrm_exp_percent: nrmExp.toFixed(1),
        
        total_months: totalMonths
    };
}


/**
 * Fetches and aggregates performance data for all districts in a given financial year (State Average).
 * Aggregation is performed in SQL, minimizing data transfer to the application server.
 * @param {string} financialYear - The financial year to query.
 * @returns {Object|null} Aggregated State metrics, or null if no data.
 */
async function getAggregatedStatePerformance(financialYear) {
    if (!financialYear) {
        return null;
    }

    try {
        const stateQuery = `
            SELECT 
                SUM(total_exp) AS total_exp,
                SUM(total_households_worked) AS total_hhs_worked,
                SUM(persondays_of_central_liability_so_far) AS total_persondays,
                SUM(number_of_completed_works) AS completed_works,
                SUM(total_no_of_hhs_completed_100_days_of_wage_employment) AS hundred_day_hhs,
                
                -- Weighted Sums for Averages
                SUM(average_wage_rate_per_day_per_person * persondays_of_central_liability_so_far) AS weighted_wage_sum,
                SUM(average_days_of_employment_provided_per_household * total_households_worked) AS weighted_days_sum,

                -- Total NRM Expenditure (calculated by NRM% * Total_Exp for each row)
                SUM((percent_of_nrm_expenditure / 100) * total_exp) AS weighted_nrm_sum,

                -- Simple Sums for Percentage Averages
                SUM(percentage_payments_generated_within_15_days) AS timely_payment_sum,
                -- Count months with actual performance data (total_exp > 0)
                COUNT(CASE WHEN total_exp > 0 THEN 1 END) AS total_months_with_data 
            FROM mgnrega_performance 
            WHERE fin_year = $1 AND total_exp > 0
        `;
        
        const stateResponse = await pool.query(stateQuery, [financialYear]);
        const row = stateResponse.rows[0];

        if (!row || !row.total_exp) { // Check if a row with data was returned
            return null;
        }

        const totalMonths = parseInt(row.total_months_with_data) || 0;
        const totalExp = parseFloat(row.total_exp) || 0;
        const totalHouseholdsWorked = parseInt(row.total_hhs_worked) || 0;
        const totalPersondays = parseInt(row.total_persondays) || 0;
        const completedWorks = parseInt(row.completed_works) || 0;
        const hundredDayHHS = parseInt(row.hundred_day_hhs) || 0;
        const weightedNrmSum = parseFloat(row.weighted_nrm_sum) || 0; // NRM Sum

        // Calculate Weighted Averages
        const averageWageRate = totalPersondays > 0 ? (parseFloat(row.weighted_wage_sum) / totalPersondays) : 0;
        const avgDaysPerHH = totalHouseholdsWorked > 0 ? (parseFloat(row.weighted_days_sum) / totalHouseholdsWorked) : 0;
        
        // NRM Exp % (Weighted): (Total NRM Exp / Total Exp) * 100
        const nrmExp = totalExp > 0 ? (weightedNrmSum / totalExp) * 100 : 0;

        // Calculate Simple Average for Timely Payment Percentage
        const timelyPayment = totalMonths > 0 ? (parseFloat(row.timely_payment_sum) / totalMonths) : 0;


        return {
            district: 'State/Aggregated',
            fin_year: financialYear,

            // Core Metrics
            // CORRECTED: Assuming total_exp is in Thousands, divide by 10,000 to get Crores
            total_exp_crore: (totalExp / 10000).toFixed(2),
            total_hhs_worked_lakh: (totalHouseholdsWorked / 100000).toFixed(2),
            total_persondays_lakh: (totalPersondays / 100000).toFixed(2),
            completed_works: completedWorks,
            hundred_day_hhs: hundredDayHHS,

            // Performance Rates (Averages)
            avg_wage_rate: averageWageRate.toFixed(2),
            avg_days_per_hh: avgDaysPerHH.toFixed(1),
            timely_payment_percent: timelyPayment.toFixed(1),
            // NRM is now a weighted average
            nrm_exp_percent: nrmExp.toFixed(1),
            
            total_months: totalMonths
        };

    } catch (error) {
        console.error("Error fetching state performance data:", error.message);
        return null;
    }
}


/**
 * Fetches and aggregates performance data grouped by financial year for a single district.
 * NOTE: Returns raw data grouped by year for client-side processing of both avg days/HH and HHS worked.
 * @param {string} district - The district name (expected to be UPPERCASE).
 * @returns {Array<Object>} An array of objects with {fin_year, avg_days_per_hh, total_hhs_worked}.
 */
async function getHistoricalDistrictPerformance(district) {
    if (!district) return [];

    try {
        // Use UPPER(district_name) to match the incoming uppercase 'district' name.
        // Also fetch total_households_worked for the new trend chart.
        const query = `
            SELECT fin_year, total_households_worked, average_days_of_employment_provided_per_household 
            FROM mgnrega_performance 
            WHERE UPPER(district_name) = $1 AND total_households_worked > 0
            ORDER BY fin_year ASC
        `;
        const response = await pool.query(query, [district]);
        const rawData = response.rows;

        // Group data by financial year for weighted average calculation
        const yearlyDataMap = new Map();

        rawData.forEach(row => {
            const year = row.fin_year;
            const hhsWorked = parseInt(row.total_households_worked) || 0;
            const avgDaysPerHH = parseFloat(row.average_days_of_employment_provided_per_household) || 0;

            if (!yearlyDataMap.has(year)) {
                yearlyDataMap.set(year, { weightedSum: 0, totalHHS: 0, totalHHSWorkedForYear: 0 }); // totalHHSWorkedForYear
            }

            const current = yearlyDataMap.get(year);
            current.weightedSum += avgDaysPerHH * hhsWorked;
            current.totalHHS += hhsWorked;
            // Sum of households worked for the 'reach' chart
            current.totalHHSWorkedForYear += hhsWorked; 
        });

        // Calculate final weighted average for each year
        const historicalData = Array.from(yearlyDataMap.entries())
            .map(([fin_year, data]) => ({
                fin_year: fin_year,
                // Weighted Avg Days per HH
                avg_days_per_hh: data.totalHHS > 0 ? (data.weightedSum / data.totalHHS).toFixed(1) : 0, 
                // Total HHs Worked for the 'reach' chart
                total_hhs_worked: data.totalHHSWorkedForYear 
            }))
            .sort((a, b) => a.fin_year.localeCompare(b.fin_year)); // Sort by year

        return historicalData;

    } catch (error) {
        console.error("Error fetching historical district performance data:", error.message);
        return [];
    }
}


// --- Routes ---

// Root route: Fetch unique financial years AND DISTRICT NAMES and render the selection page
app.get("/", async (req, res) => {
    let financialYears = [];
    let districtNames = []; // Variable for dynamic district list
    
    try {
        // 1. Query the database for a unique list of financial years, sorted descendingly
        const yearQuery = `
            SELECT DISTINCT fin_year 
            FROM mgnrega_performance 
            ORDER BY fin_year DESC
        `;
        const yearsResponse = await pool.query(yearQuery);
        financialYears = yearsResponse.rows.map(row => row.fin_year);

        // 2. Query the database for unique district names, sorted alphabetically
        const districtQuery = `
            SELECT DISTINCT district_name 
            FROM mgnrega_performance 
            WHERE district_name IS NOT NULL
            ORDER BY district_name ASC
        `;
        const districtsResponse = await pool.query(districtQuery);
        // NOTE: We pass the mixed-case names to EJS as they appear in the DB, 
        // as the datalist input field handles case-insensitivity on the front-end,
        // and the backend query will be fixed to handle the case.
        districtNames = districtsResponse.rows.map(row => row.district_name);

    } catch (error) {
        console.error("Error fetching initial data (years/districts):", error.message);
        financialYears = [];
        districtNames = []; // Ensure it's empty on error
    }
    
    // Pass the fetched years AND districts to the EJS template
    res.render("index.ejs", {
        financialYears: financialYears,
        districtNames: districtNames // Pass the dynamic list
    });
});

app.get("/district", async (req, res) => {
    // Incoming district name is converted to UPPERCASE
    const district = req.query.district?.toUpperCase(); 
    let financialYear = req.query.fin_year; 
    
    const whereClauses = [];
    const queryValues = [];
    let paramIndex = 1;

    if (!district) {
        return res.status(400).send("District parameter is missing");
    }

    // Use UPPER(district_name) to match the incoming uppercase 'district' name.
    whereClauses.push(`UPPER(district_name) = $${paramIndex++}`);
    queryValues.push(district); // The district name is already uppercased here

    whereClauses.push(`total_exp > 0`); 

    // 1. Fetch comparative state data
    let stateAggregatedData = null; 

    if (financialYear && financialYear.length > 0) {
        whereClauses.push(`fin_year = $${paramIndex++}`);
        queryValues.push(financialYear);
        
        // Fetch comparative state data ONLY when a specific year is selected
        stateAggregatedData = await getAggregatedStatePerformance(financialYear);
    } else {
        // If 'All Years' is selected, set a descriptive string for display
        financialYear = 'सर्व वर्षे (All Years)';
    }
    
    // 2. Fetch the current period's raw data
    try{
        const query = `
            SELECT * FROM mgnrega_performance 
            WHERE ${whereClauses.join(' AND ')}
            ORDER BY fin_year DESC, 
            CASE month 
                WHEN 'Jan' THEN 1 WHEN 'Feb' THEN 2 WHEN 'Mar' THEN 3 WHEN 'Apr' THEN 4
                WHEN 'May' THEN 5 WHEN 'Jun' THEN 6 WHEN 'Jul' THEN 7 WHEN 'Aug' THEN 8
                WHEN 'Sep' THEN 9 WHEN 'Oct' THEN 10 WHEN 'Nov' THEN 11 WHEN 'Dec' THEN 12
            END ASC     
        `; 
        
        const dbResponse = await pool.query(query, queryValues);
        
        const aggregatedData = aggregatePerformanceData(dbResponse.rows);
        
        // 3. Fetch all historical data for the trend chart
        // This function will use the uppercase district name for its query which is now fixed internally.
        const historicalData = await getHistoricalDistrictPerformance(district);

        // Render the performance page with all data
        res.render("performance.ejs", {
            district: district, // This is the UPPERCASE district name (e.g., DHARASHIV)
            financialYear: financialYear,
            aggregatedData: aggregatedData,
            stateAggregatedData: stateAggregatedData, // State level data
            historicalData: historicalData, 
            rawData: dbResponse.rows 
        });

    } catch (error) {
        console.error("Error fetching data from database", error.message);
        res.status(500).send("Failed to fetch district performance data: " + error.message);
    }
});

app.listen(port,() => {
    console.log(`Server is running on ${port}`);
});