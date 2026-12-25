import { createPinia } from 'pinia'
import { createApp } from 'vue'
import App from './App.vue'
import { isolate } from './isolate'
import { useAppStore } from './ui/store'
import './ui/styles.css'

createApp(App).use(createPinia()).mount('#app')
void isolate(() => useAppStore().status === 'empty')
