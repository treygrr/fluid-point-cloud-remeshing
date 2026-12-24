import { createPinia } from 'pinia'
import { createApp } from 'vue'
import App from './App.vue'
import './ui/styles.css'
import './ui/tools'

createApp(App).use(createPinia()).mount('#app')
