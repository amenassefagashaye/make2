// Multiplayer Bingo Game Server
import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { WebSocket, WebSocketClient } from "https://deno.land/std@0.177.0/ws/mod.ts";

// Types
interface Player {
  id: string;
  name: string;
  phone: string;
  stake: number;
  boardId: number;
  gameType: string;
  ws: WebSocket;
  isAdmin: boolean;
  markedNumbers: Set<number>;
  connected: boolean;
  joinedAt: Date;
}

interface GameSession {
  id: string;
  type: string;
  calledNumbers: number[];
  players: Map<string, Player>;
  gameActive: boolean;
  autoCall: boolean;
  lastCall: Date | null;
  createdAt: Date;
}

// Game State
const gameSessions = new Map<string, GameSession>();
const activeGames = new Map<string, GameSession>();

function createGameSession(type: string = '75ball'): GameSession {
  const sessionId = `game_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  
  const session: GameSession = {
    id: sessionId,
    type,
    calledNumbers: [],
    players: new Map(),
    gameActive: false,
    autoCall: true,
    lastCall: null,
    createdAt: new Date()
  };
  
  gameSessions.set(sessionId, session);
  activeGames.set(sessionId, session);
  
  return session;
}

function getActiveSession(): GameSession {
  // For simplicity, use first active session or create new
  if (activeGames.size > 0) {
    return Array.from(activeGames.values())[0];
  }
  
  return createGameSession();
}

function broadcastToSession(session: GameSession, message: any, excludePlayerId?: string) {
  const data = JSON.stringify(message);
  
  for (const [playerId, player] of session.players.entries()) {
    if (player.connected && player.ws && playerId !== excludePlayerId) {
      try {
        player.ws.send(data);
      } catch (error) {
        console.error(`Error broadcasting to player ${playerId}:`, error);
      }
    }
  }
}

function handleWebSocket(ws: WebSocket) {
  let currentPlayer: Player | null = null;
  let currentSession: GameSession | null = null;
  
  ws.onopen = () => {
    console.log('New WebSocket connection');
  };
  
  ws.onmessage = async (event: MessageEvent) => {
    try {
      const data = JSON.parse(event.data);
      await handleMessage(data, ws);
    } catch (error) {
      console.error('Error handling message:', error);
      ws.send(JSON.stringify({
        type: 'error',
        message: 'Invalid message format'
      }));
    }
  };
  
  ws.onclose = () => {
    if (currentPlayer && currentSession) {
      console.log(`Player ${currentPlayer.name} disconnected`);
      currentPlayer.connected = false;
      
      // Notify other players
      broadcastToSession(currentSession, {
        type: 'playerLeft',
        playerId: currentPlayer.id
      }, currentPlayer.id);
    }
  };
  
  ws.onerror = (error: Event) => {
    console.error('WebSocket error:', error);
  };
  
  async function handleMessage(data: any, ws: WebSocket) {
    switch (data.type) {
      case 'connect':
        // Generate session ID
        const sessionId = data.sessionId || 'default';
        currentSession = getActiveSession();
        
        ws.send(JSON.stringify({
          type: 'connected',
          sessionId: currentSession.id,
          message: 'Connected to bingo game server'
        }));
        break;
        
      case 'register':
        // Register new player
        currentSession = getActiveSession();
        
        const player: Player = {
          id: data.playerId || `player_${Date.now()}`,
          name: data.playerName,
          phone: data.playerPhone,
          stake: data.stake,
          boardId: data.boardId,
          gameType: data.gameType,
          ws: ws,
          isAdmin: false,
          markedNumbers: new Set(),
          connected: true,
          joinedAt: new Date()
        };
        
        currentPlayer = player;
        currentSession.players.set(player.id, player);
        
        // Send current game state to new player
        ws.send(JSON.stringify({
          type: 'gameState',
          state: {
            gameActive: currentSession.gameActive,
            calledNumbers: currentSession.calledNumbers,
            players: Array.from(currentSession.players.values()).map(p => ({
              id: p.id,
              name: p.name,
              stake: p.stake
            }))
          }
        }));
        
        // Notify other players
        broadcastToSession(currentSession, {
          type: 'playerJoined',
          player: {
            id: player.id,
            name: player.name,
            phone: player.phone,
            stake: player.stake
          }
        }, player.id);
        
        break;
        
      case 'mark':
        // Player marks a number
        if (!currentPlayer || !currentSession) return;
        
        currentPlayer.markedNumbers.add(data.number);
        
        // Broadcast to other players
        broadcastToSession(currentSession, {
          type: 'playerMarked',
          playerId: currentPlayer.id,
          number: data.number
        }, currentPlayer.id);
        
        break;
        
      case 'callNumber':
        // Player or admin calls a number
        if (!currentSession) return;
        
        const number = data.number;
        const display = data.display || number.toString();
        
        if (!currentSession.calledNumbers.includes(number)) {
          currentSession.calledNumbers.push(number);
          currentSession.lastCall = new Date();
          
          // Broadcast to all players
          broadcastToSession(currentSession, {
            type: 'numberCalled',
            number: number,
            display: display,
            totalCalled: currentSession.calledNumbers.length
          });
        }
        
        break;
        
      case 'winDetected':
        // Player detects a win
        if (!currentPlayer || !currentSession) return;
        
        console.log(`Player ${currentPlayer.name} detected win with pattern ${data.pattern}`);
        
        // Broadcast win detection
        broadcastToSession(currentSession, {
          type: 'winDetected',
          playerId: currentPlayer.id,
          playerName: currentPlayer.name,
          pattern: data.pattern
        });
        
        break;
        
      case 'winClaim':
        // Player claims win
        if (!currentPlayer || !currentSession) return;
        
        console.log(`Player ${currentPlayer.name} claims win!`);
        
        // Calculate win amount (80% of players * stake * 97%)
        const totalStakes = Array.from(currentSession.players.values())
          .filter(p => p.connected)
          .reduce((sum, p) => sum + p.stake, 0);
        
        const winAmount = Math.floor(0.8 * totalStakes * 0.97);
        
        // Broadcast win announcement
        broadcastToSession(currentSession, {
          type: 'winAnnouncement',
          winner: {
            playerId: currentPlayer.id,
            playerName: currentPlayer.name,
            pattern: data.pattern,
            winAmount: winAmount,
            claimedAt: new Date().toISOString()
          }
        });
        
        // Reset game after win
        setTimeout(() => {
          currentSession!.calledNumbers = [];
          currentSession!.gameActive = false;
          currentSession!.players.forEach(p => p.markedNumbers.clear());
          
          broadcastToSession(currentSession!, {
            type: 'gameReset',
            message: 'Game reset for next round'
          });
        }, 10000);
        
        break;
        
      case 'adminCall':
        // Admin calls a number
        if (!currentSession || !currentPlayer?.isAdmin) return;
        
        // Generate random number based on game type
        const range = currentSession.type === '75ball' ? 75 :
                     currentSession.type === '90ball' ? 90 :
                     currentSession.type === '30ball' ? 30 :
                     currentSession.type === '50ball' ? 50 :
                     currentSession.type === 'pattern' ? 75 : 90;
        
        let newNumber: number;
        do {
          newNumber = Math.floor(Math.random() * range) + 1;
        } while (currentSession.calledNumbers.includes(newNumber));
        
        currentSession.calledNumbers.push(newNumber);
        currentSession.lastCall = new Date();
        
        // Format display
        let displayText = newNumber.toString();
        if (['75ball', '50ball', 'pattern'].includes(currentSession.type)) {
          const letters = 'BINGO';
          const columnSize = currentSession.type === '50ball' ? 10 : 15;
          const columnIndex = Math.min(Math.floor((newNumber - 1) / columnSize), 4);
          displayText = `${letters[columnIndex]}-${newNumber}`;
        }
        
        // Broadcast to all players
        broadcastToSession(currentSession, {
          type: 'numberCalled',
          number: newNumber,
          display: displayText,
          totalCalled: currentSession.calledNumbers.length,
          calledByAdmin: true
        });
        
        break;
        
      case 'adminControl':
        // Admin game controls
        if (!currentSession || !currentPlayer?.isAdmin) return;
        
        switch (data.action) {
          case 'startGame':
            currentSession.gameActive = true;
            currentSession.calledNumbers = [];
            
            broadcastToSession(currentSession, {
              type: 'gameStarted',
              message: 'Game started by admin',
              startedAt: new Date().toISOString()
            });
            break;
            
          case 'resetGame':
            currentSession.gameActive = false;
            currentSession.calledNumbers = [];
            currentSession.players.forEach(p => p.markedNumbers.clear());
            
            broadcastToSession(currentSession, {
              type: 'gameReset',
              message: 'Game reset by admin'
            });
            break;
            
          case 'toggleAutoCall':
            currentSession.autoCall = !currentSession.autoCall;
            
            broadcastToSession(currentSession, {
              type: 'autoCallToggled',
              autoCall: currentSession.autoCall
            });
            break;
        }
        break;
        
      case 'ping':
        // Keep-alive ping
        ws.send(JSON.stringify({ type: 'pong', timestamp: Date.now() }));
        break;
    }
  }
}

// HTTP server for WebSocket connections
async function handleRequest(req: Request): Promise<Response> {
  if (req.headers.get("upgrade") === "websocket") {
    const { socket, response } = Deno.upgradeWebSocket(req);
    
    socket.onopen = () => {
      console.log("WebSocket connection established");
    };
    
    socket.onmessage = (event) => {
      handleWebSocket(socket as unknown as WebSocket);
    };
    
    socket.onclose = () => {
      console.log("WebSocket connection closed");
    };
    
    socket.onerror = (error) => {
      console.error("WebSocket error:", error);
    };
    
    return response;
  }
  
  // Return simple HTML for testing
  return new Response(`
    <!DOCTYPE html>
    <html>
      <head>
        <title>Bingo Game Server</title>
      </head>
      <body>
        <h1>Bingo Game Server is Running</h1>
        <p>WebSocket endpoint: ws://${req.headers.get('host')}/</p>
        <p>Active games: ${activeGames.size}</p>
        <p>Total players: ${Array.from(activeGames.values())
          .reduce((sum, game) => sum + game.players.size, 0)}</p>
      </body>
    </html>
  `, {
    headers: { "content-type": "text/html" },
  });
}

// Start server
const port = 8000;
console.log(`Bingo game server running on http://localhost:${port}`);
serve(handleRequest, { port });