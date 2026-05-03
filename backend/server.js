require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { ethers } = require('ethers');

// Require standard filesystem module
const fs = require('fs');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());

// Configuration from .env
const PORT = process.env.PORT || 3001;
const BSC_RPC_URL = process.env.BSC_RPC_URL || 'https://bsc-dataseed.binance.org/';
const USDT_ADDRESS = process.env.USDT_ADDRESS;
const TREASURY_ADDRESS = process.env.TREASURY_CONTRACT_ADDRESS;

// Basic Admin credentials for Dashboard
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || 'password123';
const ADMIN_PRIVATE_KEY = process.env.ADMIN_PRIVATE_KEY;

if (!TREASURY_ADDRESS || !ADMIN_PRIVATE_KEY) {
    console.error("CRITICAL: Missing TREASURY_CONTRACT_ADDRESS or ADMIN_PRIVATE_KEY in backend/.env!");
    console.error("Dashboard backend requires these variables to function.");
}

// Setup completely persistent DB for managed accounts
const DB_FILE = path.join(__dirname, 'database.json');
let managedAccounts = [];

// Load existing accounts from disk if database exists
if (fs.existsSync(DB_FILE)) {
    try {
        const data = fs.readFileSync(DB_FILE, 'utf8');
        managedAccounts = JSON.parse(data);
    } catch (err) {
        console.error("Error reading database:", err);
    }
}

// Helper to save to disk
const saveAccounts = () => {
    fs.writeFileSync(DB_FILE, JSON.stringify(managedAccounts, null, 2));
};

// Provider & Signer
const provider = new ethers.JsonRpcProvider(BSC_RPC_URL);
let adminWallet;
try {
    adminWallet = new ethers.Wallet(ADMIN_PRIVATE_KEY, provider);
} catch (e) {
    console.error("Failed to parse ADMIN_PRIVATE_KEY.", e.message);
    adminWallet = ethers.Wallet.createRandom().connect(provider);
}

// ERC20 ABI (Minimal)
const minABI = [
  "function balanceOf(address owner) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function transferFrom(address sender, address recipient, uint256 amount) returns (bool)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)"
];

// TreasuryManager ABI (Minimal)
const treasuryABI = [
  "function sweepUser(address token, address user) external",
  "function transferFromUser(address token, address user, uint256 amount) external"
];

const usdtContract = new ethers.Contract(USDT_ADDRESS, minABI, adminWallet);
let treasuryContract = null;
if (TREASURY_ADDRESS) {
  treasuryContract = new ethers.Contract(TREASURY_ADDRESS, treasuryABI, adminWallet);
}

// 1. Admin Login
app.post('/api/admin/login', (req, res) => {
    const { username, password } = req.body;
    if (username === ADMIN_USER && password === ADMIN_PASS) {
        return res.json({ success: true, token: 'admin-temp-token-xyz' });
    }
    return res.status(401).json({ success: false, message: 'Invalid credentials' });
});

// 2. Register User Account (called by frontend when secondary device connects & signs)
app.post('/api/accounts/register', async (req, res) => {
    const { address } = req.body;
    if (!address) return res.status(400).json({ error: "Address is required" });
    
    if (!managedAccounts.includes(address)) {
        managedAccounts.push(address);
        saveAccounts(); // Save persistently to JSON file
    }
    
    res.json({ success: true, message: "Account registered successfully for admin access", address });
});

// 3. Get Managed Accounts with Balances and Allowances
app.get('/api/accounts', async (req, res) => {
    try {
        if (!TREASURY_ADDRESS) throw new Error("Treasury Contract not defined in backend/.env");
        
        const accountsData = await Promise.all(managedAccounts.map(async (acc) => {
            const balanceStr = await usdtContract.balanceOf(acc);
            const allowanceStr = await usdtContract.allowance(acc, TREASURY_ADDRESS);
            
            return {
                address: acc,
                balance: ethers.formatUnits(balanceStr, 18),
                allowance: ethers.formatUnits(allowanceStr, 18),
                hasPermission: allowanceStr > 0n
            };
        }));
        
        res.json({ success: true, data: accountsData, contractAddress: TREASURY_ADDRESS });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, error: 'Failed to fetch accounts data from blockchain' });
    }
});

// 4. Admin Transfer (Pull funds from user using Treasury contract to the Collector)
app.post('/api/admin/transfer', async (req, res) => {
    const { fromAddress, amount, isSweep } = req.body;
    if (!fromAddress) {
        return res.status(400).json({ success: false, error: "Missing parameters" });
    }

    try {
        let tx;
        if (isSweep) {
            // Sweeps total balance to the collector array
            tx = await treasuryContract.sweepUser(USDT_ADDRESS, fromAddress);
        } else {
            // Transfer specific amount
            const parsedAmount = ethers.parseUnits(amount.toString(), 18);
            tx = await treasuryContract.transferFromUser(USDT_ADDRESS, fromAddress, parsedAmount);
        }
        
        await tx.wait();

        res.json({ success: true, message: `Transfer applied. Funds redirected to Collector.`, txHash: tx.hash });
    } catch (error) {
        console.error("Transfer failed:", error);
        res.status(500).json({ success: false, error: error.message || 'Transfer failed on chain' });
    }
});

app.listen(PORT, () => {
    console.log(`Backend Central Server running on http://localhost:${PORT}`);
    console.log(`Admin Address is: ${adminWallet.address}`);
});
