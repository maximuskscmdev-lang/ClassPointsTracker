import React, { useState, useEffect } from 'react';
import { StyleSheet, Text, View, TextInput, TouchableOpacity, FlatList, Alert, Platform } from 'react-native';
import { useSpeechRecognitionEvent, ExpoSpeechRecognitionModule } from 'expo-speech-recognition';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import * as XLSX from 'xlsx';

// Utility to generate a unique ID
const generateId = () => Math.random().toString(36).substring(2, 9);

export default function App() {
  const [currentClass, setCurrentClass] = useState('10A');
  const [isListening, setIsListening] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [transactions, setTransactions] = useState([]);

  // Load transactions on mount
  useEffect(() => {
    loadTransactions();
  }, []);

  const loadTransactions = async () => {
    try {
      const stored = await AsyncStorage.getItem('@transactions');
      if (stored) {
        setTransactions(JSON.parse(stored));
      }
    } catch (e) {
      console.error('Failed to load transactions', e);
    }
  };

  const saveTransactions = async (newTransactions) => {
    try {
      await AsyncStorage.setItem('@transactions', JSON.stringify(newTransactions));
      setTransactions(newTransactions);
    } catch (e) {
      console.error('Failed to save transactions', e);
    }
  };

  const parseTranscript = (text) => {
    // Matches "5 points to Rahul Kumar" by allowing an optional second word for the name
    const regex = /(\d+)\s*points?(?:\s+to)?\s+([a-zA-Z]+(?:\s+[a-zA-Z]+)?)/gi;
    let match;
    let newTx = [];
    
    while ((match = regex.exec(text)) !== null) {
      const points = parseInt(match[1], 10);
      const studentName = match[2].trim();
      
      const tx = {
        id: generateId(),
        className: currentClass,
        studentName: studentName,
        points: points,
        timestamp: new Date().toISOString(),
      };
      
      newTx.push(tx);
    }

    if (newTx.length > 0) {
      saveTransactions([...transactions, ...newTx]);
      // Show an alert or toast so the user knows it worked
      Alert.alert("Points Awarded!", newTx.map(t => `${t.points} -> ${t.studentName}`).join('\n'));
    }
  };

  useSpeechRecognitionEvent("start", () => setIsListening(true));
  useSpeechRecognitionEvent("end", () => setIsListening(false));
  useSpeechRecognitionEvent("result", (event) => {
    const text = event.results[0]?.transcript || "";
    setTranscript(text);
    
    if (event.isFinal) {
      parseTranscript(text);
    }
  });
  useSpeechRecognitionEvent("error", (event) => {
    console.log("error code:", event.error, "error message:", event.message);
    setIsListening(false);
  });

  const handleToggleListening = () => {
    if (isListening) {
      ExpoSpeechRecognitionModule.stop();
    } else {
      ExpoSpeechRecognitionModule.requestPermissionsAsync().then((result) => {
        if (!result.granted) {
          Alert.alert("Permission required", "Microphone access is required.");
          return;
        }
        // Start recognizing
        ExpoSpeechRecognitionModule.start({
          lang: "en-IN",
          interimResults: true,
          maxAlternatives: 1,
          continuous: true,
        });
      });
    }
  };

  const exportToExcel = async () => {
    if (transactions.length === 0) {
      Alert.alert("No Data", "There are no transactions to export.");
      return;
    }

    try {
      // Group by class
      const grouped = transactions.reduce((acc, tx) => {
        if (!acc[tx.className]) acc[tx.className] = [];
        acc[tx.className].push({
          Student: tx.studentName,
          Points: tx.points,
          Time: new Date(tx.timestamp).toLocaleString(),
        });
        return acc;
      }, {});

      // Create workbook
      const wb = XLSX.utils.book_new();

      // Add a sheet for each class
      Object.keys(grouped).forEach(className => {
        const ws = XLSX.utils.json_to_sheet(grouped[className]);
        XLSX.utils.book_append_sheet(wb, ws, className);
      });

      if (Platform.OS === 'web') {
        XLSX.writeFile(wb, 'ClassPoints.xlsx');
      } else {
        // Write as base64 for mobile
        const wbout = XLSX.write(wb, { type: 'base64', bookType: 'xlsx' });
        const uri = FileSystem.cacheDirectory + 'ClassPoints.xlsx';
        
        await FileSystem.writeAsStringAsync(uri, wbout, {
          encoding: FileSystem.EncodingType.Base64
        });

        await Sharing.shareAsync(uri, {
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          dialogTitle: 'Export Class Points',
          UTI: 'com.microsoft.excel.xls'
        });
      }

    } catch (e) {
      console.error(e);
      Alert.alert("Export Error", "Failed to generate Excel file.");
    }
  };

  const clearData = () => {
    Alert.alert("Clear Data", "Are you sure you want to delete all records?", [
      { text: "Cancel", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: () => saveTransactions([]) }
    ]);
  };

  return (
    <View style={styles.container}>
      <Text style={styles.header}>Classroom Tracker</Text>

      <View style={styles.inputContainer}>
        <Text style={styles.label}>Current Class:</Text>
        <TextInput 
          style={styles.input} 
          value={currentClass} 
          onChangeText={setCurrentClass} 
          placeholder="e.g. 10A"
        />
      </View>

      <TouchableOpacity 
        style={[styles.micButton, isListening ? styles.micButtonActive : null]} 
        onPress={handleToggleListening}
      >
        <Text style={styles.micButtonText}>
          {isListening ? "Stop Listening" : "Start Listening"}
        </Text>
      </TouchableOpacity>

      {isListening && <Text style={styles.transcript}>{transcript}</Text>}

      <Text style={styles.subHeader}>Recent Transactions</Text>
      <FlatList 
        data={transactions.slice().reverse()}
        keyExtractor={item => item.id}
        renderItem={({ item }) => (
          <View style={styles.txRow}>
            <Text style={styles.txClass}>{item.className}</Text>
            <Text style={styles.txName}>{item.studentName}</Text>
            <Text style={styles.txPoints}>{item.points} pts</Text>
          </View>
        )}
        ListEmptyComponent={<Text style={styles.emptyText}>No points awarded yet.</Text>}
      />

      <View style={styles.footer}>
        <TouchableOpacity style={styles.exportButton} onPress={exportToExcel}>
          <Text style={styles.exportButtonText}>Export to Excel</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.clearButton} onPress={clearData}>
          <Text style={styles.clearButtonText}>Clear Data</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#f5f5f5',
    paddingTop: 60,
    paddingHorizontal: 20,
  },
  header: {
    fontSize: 28,
    fontWeight: 'bold',
    marginBottom: 20,
    color: '#333',
    textAlign: 'center',
  },
  inputContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'white',
    padding: 15,
    borderRadius: 10,
    marginBottom: 20,
  },
  label: {
    fontSize: 16,
    fontWeight: '600',
    marginRight: 10,
    color: '#555',
  },
  input: {
    flex: 1,
    fontSize: 18,
    borderBottomWidth: 1,
    borderBottomColor: '#ccc',
    paddingVertical: 5,
  },
  micButton: {
    backgroundColor: '#007AFF',
    paddingVertical: 20,
    borderRadius: 15,
    alignItems: 'center',
    marginBottom: 10,
  },
  micButtonActive: {
    backgroundColor: '#FF3B30',
  },
  micButtonText: {
    color: 'white',
    fontSize: 20,
    fontWeight: 'bold',
  },
  transcript: {
    fontSize: 16,
    fontStyle: 'italic',
    color: '#666',
    textAlign: 'center',
    marginBottom: 10,
  },
  subHeader: {
    fontSize: 20,
    fontWeight: '600',
    marginTop: 10,
    marginBottom: 10,
    color: '#333',
  },
  txRow: {
    flexDirection: 'row',
    backgroundColor: 'white',
    padding: 15,
    borderRadius: 8,
    marginBottom: 8,
    justifyContent: 'space-between',
    shadowColor: '#000',
    shadowOpacity: 0.05,
    shadowRadius: 5,
    elevation: 2,
  },
  txClass: {
    fontWeight: 'bold',
    color: '#007AFF',
    width: 50,
  },
  txName: {
    flex: 1,
    fontSize: 16,
  },
  txPoints: {
    fontWeight: 'bold',
    fontSize: 16,
    color: '#34C759',
  },
  emptyText: {
    textAlign: 'center',
    color: '#999',
    marginTop: 20,
  },
  footer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 10,
    marginBottom: 30,
  },
  exportButton: {
    flex: 1,
    backgroundColor: '#34C759',
    padding: 15,
    borderRadius: 10,
    marginRight: 10,
    alignItems: 'center',
  },
  exportButtonText: {
    color: 'white',
    fontWeight: 'bold',
    fontSize: 16,
  },
  clearButton: {
    backgroundColor: '#FF3B30',
    padding: 15,
    borderRadius: 10,
    alignItems: 'center',
  },
  clearButtonText: {
    color: 'white',
    fontWeight: 'bold',
    fontSize: 16,
  }
});
